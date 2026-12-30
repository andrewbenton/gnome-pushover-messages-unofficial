// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {activeRef, migrate} from './sessionStore.js';

function schedule(seconds, callback) {
    const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
    return () => GLib.Source.remove(id);
}

const interval = 7;

function delivery({title, app, priority}) {
    const heading = [title, app].find(value => typeof value === 'string' && value.trim()) ?? 'Pushover';
    if (typeof priority === 'string' && /^[+-]?\d+$/.test(priority))
        priority = Number(priority);

    if (priority === -2)
        return {suppress: true};
    if (Number.isInteger(priority) && priority >= 2)
        return {title: heading, emergency: true};
    const urgency = priority === -1 ? 'LOW' : priority === 1 ? 'HIGH' : 'NORMAL';
    return {title: heading, urgency};
}

export class Poller {
    constructor(settings, store, api, notify, timer = schedule, notifyEmergency) {
        Object.assign(this, {settings, store, api, notify, timer, notifyEmergency});
    }

    start() {
        const previous = this.settings.get_string('recovery');
        migrate(this.settings);
        this.handler = this.settings.connect('changed', () => this.sync());
        this.sync();
        const recovery = this.settings.get_string('recovery');
        if (previous !== recovery && ['migration', 'signin'].includes(recovery)) {
            this.warn(recovery === 'migration'
                ? 'Could not clear old credentials. Check Pushover Settings.'
                : 'Open Pushover Settings to sign in again.');
        }
    }

    warn(message) {
        try {
            this.notify('Pushover paused', message);
        } catch {
            // The stopped state persists even if the tray is unavailable.
        }
    }

    stop() {
        this.settings.disconnect(this.handler);
        this.reset();
    }

    reset() {
        this.unschedule?.();
        this.unschedule = null;
        this.run?.cancel.cancel();
        this.run = null;
    }

    sync() {
        const ref = activeRef(this.settings);
        const enabled = this.settings.get_boolean('connected');
        const recovery = this.settings.get_string('recovery');
        if (!enabled || recovery || !ref) {
            this.reset();
            return;
        }
        if (this.run?.ref === ref)
            return;
        this.reset();
        this.run = {ref, cancel: new Gio.Cancellable(), seen: new Set(), delay: interval};
        this.poll(this.run);
    }

    current(run) {
        return this.run === run && activeRef(this.settings) === run.ref &&
            this.settings.get_boolean('connected') && !this.settings.get_string('recovery');
    }

    async poll(run) {
        if (!this.current(run))
            return;
        let outcome;
        try {
            outcome = await this.fetch(run);
        } catch {
            outcome = 'rejected';
        }
        if (!this.current(run))
            return;
        if (outcome === 'ok') {
            // Wait for the entire poll, including any required acknowledgment.
            if (this.settings.get_string('rejected-device-ref') === run.ref)
                this.settings.reset('rejected-device-ref');
            run.delay = interval;
        } else if (['temporary', 'offline'].includes(outcome))
            run.delay = Math.min(run.delay * 2, 300);
        else {
            if (outcome === 'expired')
                this.store.signOut('expired');
            else {
                if (outcome === 'device')
                    this.settings.set_string('rejected-device-ref', run.ref);
                this.settings.set_string('recovery', outcome);
                this.settings.set_boolean('connected', false);
            }
            this.warn('Open Pushover Settings to restore notifications.');
            return;
        }
        this.unschedule = this.timer(run.delay, () => {
            if (this.current(run)) {
                this.unschedule = null;
                return this.poll(run);
            }
        });
    }

    async fetch(run) {
        if (!run.record) {
            const result = await this.store.load(false, run.cancel);
            if (!this.current(run) || result.kind !== 'ok')
                return result.kind;
            run.record = result.record;
        }
        const {kind, messages} = await this.api.messages(run.record, run.cancel);
        if (!this.current(run) || kind !== 'ok')
            return kind;

        // Deliver in ID order so a failed notification stops before any higher ID.
        messages.sort((a, b) => Number(BigInt(a.id_str) - BigInt(b.id_str)));
        let highest;
        for (const message of messages) {
            if (!this.current(run))
                return;
            if (run.lastDeletedID && BigInt(message.id_str) <= BigInt(run.lastDeletedID))
                continue;
            highest = message.id_str;
            if (!run.seen.has(message.id_str)) {
                try {
                    const decision = delivery(message);
                    if (decision.emergency)
                        this.notifyEmergency(message, decision.title);
                    else if (!decision.suppress)
                        this.notify(decision.title, message.message, message.icon, decision.urgency);
                } catch {
                    return 'temporary';
                }
                run.seen.add(message.id_str);
            }
        }
        if (!highest || !this.current(run))
            return 'ok';
        const result = await this.api.update(run.record, highest, run.cancel);
        if (this.current(run) && result === 'ok') {
            run.lastDeletedID = highest;
            for (const id of run.seen) {
                if (BigInt(id) <= BigInt(highest))
                    run.seen.delete(id);
            }
        }
        return result;
    }
}
