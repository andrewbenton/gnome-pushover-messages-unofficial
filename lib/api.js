// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2022 Christian Wittenberg
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {present} from './sessionStore.js';

const base = 'https://api.pushover.net/1/';
const operations = new Set(['Login', 'Device registration', 'Message retrieval', 'Highest message update']);

async function send(url, form, cancel) {
    const session = new Soup.Session({timeout: 30});
    const message = form
        ? Soup.Message.new_from_encoded_form('POST', url, Soup.form_encode_hash(form))
        : Soup.Message.new('GET', url);
    message.add_flags(Soup.MessageFlags.NO_REDIRECT);
    return new Promise(resolve => {
        session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancel, (source, result) => {
            const http = message.status_code;
            try {
                const bytes = source.send_and_read_finish(result);
                resolve({http, body: bytes.get_data()});
            } catch {
                resolve({http, failure: 'offline'});
            }
        });
    });
}

function classify({http, data, failure}, operation) {
    if (http >= 500 || http === 429 || http === 408)
        return 'temporary';
    if (http === 401 || http === 403)
        return 'rejected';
    if (failure)
        return failure;
    if (http === 200 && (data?.status === 1 ||
        (operation === 'Highest message update' && data?.status === '1')))
        return 'ok';
    if (data?.status === 0)
        return 'rejected';
    return 'malformed';
}

function invalidSession(errors) {
    // Only complete rejection messages justify deleting a keyring record.
    const messages = Array.isArray(errors) ? errors : [errors];
    for (const message of messages) {
        if (typeof message !== 'string')
            continue;
        const text = message.trim().toLowerCase().replace(/[.!]$/, '');
        if (/^unauthori[sz]ed$/.test(text) ||
            /^(invalid|expired|revoked) (session( secret)?|secret)$/.test(text) ||
            /^(session( secret)?|secret) (is |has been |has )?(invalid|expired|revoked)$/.test(text))
            return true;
    }
    return ['session', 'secret'].some(field => {
        const value = errors?.[field];
        const reasons = Array.isArray(value) ? value : [value];
        return reasons.some(reason => typeof reason === 'string' &&
            /^(is |has been |has )?(invalid|expired|revoked)[.!]?$/i.test(reason.trim()));
    });
}

function pollResult(response) {
    const {kind, data, http} = response;
    if (kind !== 'rejected')
        return kind;
    const errors = data?.errors ?? data?.error ?? '';
    if (/device/i.test(JSON.stringify(errors)))
        return 'device';
    if ([401, 403].includes(http) || invalidSession(errors))
        return 'expired';
    return 'rejected';
}

export class PushoverAPI {
    constructor(settings, transport = send, log = message => console.log(message)) {
        this.settings = settings;
        this.transport = transport;
        this.log = log;
    }

    async httpRequest(path, form, cancel, operation) {
        let response;
        try {
            const {http, body, failure} = await this.transport(base + path, form, cancel);
            response = {http, failure: failure ? 'offline' : undefined};
            if (!failure) {
                try {
                    const text = typeof body === 'string' ? body :
                        new TextDecoder('utf-8', {fatal: true}).decode(body);
                    response.data = JSON.parse(text);
                } catch {
                    response.failure = 'malformed';
                }
            }
        } catch {
            response = {http: 0, failure: 'offline'};
        }
        response.kind = classify(response, operation);
        if (this.settings.get_boolean('debug')) {
            const label = operations.has(operation) ? operation : 'Request';
            const {http} = response;
            const code = Number.isInteger(http) && http >= 100 && http <= 599 ? ` HTTP ${http}` : '';
            this.log(`${label}:${code} ${response.kind}`);
        }
        return response;
    }

    async login(email, password, twofa, cancel) {
        const form = {email, password};
        if (twofa !== undefined)
            form.twofa = twofa;
        const {http, data, kind} = await this.httpRequest('users/login.json', form, cancel, 'Login');
        if (http === 412 && data?.status === 0 && twofa === undefined)
            return {kind: 'challenge'};
        if (kind === 'rejected')
            return {kind: twofa === undefined ? 'credentials' : 'wrongCode'};
        if (kind !== 'ok')
            return {kind};
        if (!present(data.id) || !present(data.secret))
            return {kind: 'malformed'};
        return {kind, user: data.id, secret: data.secret};
    }

    async register(name, secret, cancel) {
        const form = {name, secret, os: 'O'};
        const {data, kind} = await this.httpRequest('devices.json', form, cancel, 'Device registration');
        if (kind === 'rejected' && data?.errors?.name) {
            const conflicts = [data.errors.name].flat().some(s =>
                typeof s === 'string' && /already (been taken|exists|in use)/i.test(s));
            return {kind: conflicts ? 'conflict' : 'name'};
        }
        if (kind !== 'ok')
            return {kind};
        return present(data.id) ? {kind, device: data.id} : {kind: 'malformed'};
    }

    async messages({secret, device}, cancel) {
        const query = Soup.form_encode_hash({secret, device_id: device});
        const response = await this.httpRequest(`messages.json?${query}`, null, cancel, 'Message retrieval');
        const kind = pollResult(response);
        if (kind !== 'ok')
            return {kind};
        const {messages} = response.data;
        if (!Array.isArray(messages) || messages.some(m =>
            !present(m?.id_str) || !/^\d+$/.test(m.id_str) || typeof m.message !== 'string'))
            return {kind: 'temporary'}; // Retry the entire batch without recording partial delivery.
        return {kind, messages};
    }

    async update({secret, device}, message, cancel) {
        const path = `devices/${encodeURIComponent(device)}/update_highest_message.json`;
        return pollResult(await this.httpRequest(path, {message, secret}, cancel, 'Highest message update'));
    }
}
