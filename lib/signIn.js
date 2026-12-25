// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import {activeRef, present, validName} from './sessionStore.js';

// Only an explicit UI action advances a challenge or a name conflict.
export class SignIn {
    constructor(settings, store, api, render) {
        Object.assign(this, {settings, store, api, render});
    }

    cancel() {
        this.attempt?.cancel.cancel();
        this.finish('cancelled');
    }

    finish(state) {
        if (this.attempt) {
            delete this.attempt.password;
            delete this.attempt.candidate;
        }
        this.attempt = null;
        this.render(state);
    }

    async step(attempt, operation) {
        if (!attempt || attempt.busy)
            return;
        if (activeRef(this.settings) !== attempt.previous)
            return this.finish('cancelled');
        attempt.busy = true;
        this.render('busy');
        let state;
        try {
            state = await operation();
        } catch {
            state = 'unavailable';
        }
        if (attempt !== this.attempt)
            return;
        if (['challenge', 'wrongCode', 'conflict'].includes(state)) {
            attempt.busy = false;
            attempt.prompt = state;
            this.render(state);
        } else {
            this.finish(state);
        }
    }

    pauseDelivery() {
        if (!this.settings.get_boolean('connected'))
            return true;
        return this.settings.set_boolean('connected', false) &&
            !this.settings.get_boolean('connected');
    }

    start(email, password, name) {
        if (this.attempt)
            return;
        if (!present(email) || !/^[^\s@]+@[^\s@]+$/.test(email) || !present(password))
            return this.finish('incomplete');
        if (!validName(name))
            return this.finish('name');
        if (!['connected', 'session-ref', 'pending-deletions', 'recovery']
            .every(key => this.settings.is_writable(key)))
            return this.finish('saveFailed');
        if (!this.pauseDelivery())
            return this.finish('pauseFailed');
        const previous = activeRef(this.settings);
        const attempt = {email, password, name, previous, cancel: new Gio.Cancellable()};
        this.attempt = attempt;
        return this.step(attempt, async () => {
            const {kind, record} = await this.store.load(false, attempt.cancel);
            if (!['ok', 'empty', 'missing', 'corrupt'].includes(kind))
                return kind;
            if (attempt !== this.attempt || previous !== activeRef(this.settings))
                return 'cancelled';
            if (record?.name === name && this.settings.get_string('recovery') !== 'device' &&
                this.settings.get_string('rejected-device-ref') !== previous)
                attempt.existing = {user: record.user, device: record.device};
            return this.authenticate(attempt);
        });
    }

    submit(code) {
        const attempt = this.attempt;
        if (['challenge', 'wrongCode'].includes(attempt?.prompt) && code.trim())
            return this.step(attempt, () => this.authenticate(attempt, code));
    }

    resolveConflict(name) {
        const attempt = this.attempt;
        if (attempt?.prompt !== 'conflict' || attempt.busy)
            return;
        if (!validName(name) || name === attempt.name)
            return this.render('conflict');
        attempt.name = name;
        return this.step(attempt, () => this.register(attempt));
    }

    async authenticate(attempt, code) {
        const result = await this.api.login(attempt.email, attempt.password, code, attempt.cancel);
        if (attempt !== this.attempt || attempt.previous !== activeRef(this.settings))
            return 'cancelled';
        if (result.kind !== 'ok')
            return result.kind;
        delete attempt.password;
        delete attempt.email;
        attempt.candidate = result;
        if (attempt.existing?.user === result.user)
            return this.save(attempt, attempt.existing.device);
        return this.register(attempt);
    }

    async register(attempt) {
        const result = await this.api.register(attempt.name, attempt.candidate.secret,
            attempt.cancel);
        if (attempt !== this.attempt || attempt.previous !== activeRef(this.settings))
            return 'cancelled';
        if (result.kind !== 'ok')
            return result.kind;
        return this.save(attempt, result.device);
    }

    save(attempt, device) {
        return this.store.save({...attempt.candidate, device, name: attempt.name},
            attempt.previous, attempt.cancel);
    }
}
