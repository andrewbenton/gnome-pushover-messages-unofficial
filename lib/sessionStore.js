// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';

export function migrate(settings) {
    const legacy = ['password', 'email', 'deviceid'];
    const hadLegacy = legacy.some(key => settings.get_user_value(key) !== null);
    for (const key of legacy)
        settings.reset(key);
    const clean = legacy.every(key => settings.get_string(key) === '' &&
        settings.get_user_value(key) === null);
    if (!clean || (!settings.get_string('session-ref') &&
        (hadLegacy || settings.get_boolean('connected')))) {
        settings.set_boolean('connected', false);
        settings.set_string('recovery', clean ? 'signin' : 'migration');
    }
    if (clean && settings.get_string('recovery') === 'migration')
        settings.set_string('recovery', 'signin');
    return clean;
}

export function activeRef(settings) {
    if (settings.get_string('recovery') === 'deleting')
        return '';
    const ref = settings.get_string('session-ref');
    return settings.get_strv('pending-deletions').includes(ref) ? '' : ref;
}

function call(target, method, ...args) {
    return new Promise((resolve, reject) => {
        target[method](...args, (_, result) => {
            try {
                resolve(target[`${method}_finish`](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function attributes(ref) {
    return {extension: 'gnome-pushover-messages-unofficial@iwont.cyou', ref};
}
export const label = 'Pushover device session';

// Use the default persistent collection directly. Password lookup helpers may
// implicitly prompt to unlock, which must never happen in Shell.
class Keyring {
    async open(unlock, cancel) {
        const {default: Secret} = await import('gi://Secret?version=1');
        const service = await call(Secret.Service, 'get', Secret.ServiceFlags.OPEN_SESSION, cancel);
        const collection = await call(Secret.Collection, 'for_alias', service,
            Secret.COLLECTION_DEFAULT, Secret.CollectionFlags.NONE, cancel);
        if (!collection)
            throw new Error();
        if (collection.get_locked() && unlock)
            await call(service, 'unlock', [collection], cancel);
        if (collection.get_locked())
            return null;
        const string = Secret.SchemaAttributeType.STRING;
        const schema = Secret.Schema.new('org.gnome.shell.extensions.pushover.Session',
            Secret.SchemaFlags.NONE, {extension: string, ref: string});
        const search = (ref, flags) =>
            call(collection, 'search', schema, attributes(ref), flags, cancel);
        return {
            async read(ref) {
                const [item] = await search(ref, Secret.SearchFlags.LOAD_SECRETS);
                if (!item)
                    return null;
                return item.get_secret().get_text();
            },
            async write(ref, text) {
                const value = Secret.Value.new(text, -1, 'text/plain');
                await call(Secret.Item, 'create', collection, schema, attributes(ref),
                    label, value, Secret.ItemCreateFlags.NONE, cancel);
            },
            async remove(ref) {
                for (const item of await search(ref, Secret.SearchFlags.ALL)) {
                    if (!await call(item, 'delete', cancel))
                        throw new Error();
                }
            },
        };
    }
}

function valid(record) {
    return record?.version === 1 && ['user', 'secret', 'device', 'name'].every(key =>
        typeof record[key] === 'string' && record[key].trim() !== '');
}

export class SessionStore {
    constructor(settings, backend = new Keyring()) {
        this.settings = settings;
        this.backend = backend;
    }

    async load(unlock = false, cancel = null) {
        const ref = activeRef(this.settings);
        try {
            const store = await this.backend.open(unlock, cancel);
            if (!store)
                return {kind: 'locked'};
            if (!ref)
                return {kind: 'empty'};
            const text = await store.read(ref);
            if (text === null)
                return {kind: 'missing'};
            try {
                const record = JSON.parse(text);
                if (valid(record))
                    return {kind: 'ok', record};
            } catch {
                // Never propagate parser diagnostics containing secret data.
            }
            return {kind: 'corrupt'};
        } catch {
            return {kind: 'unavailable'};
        }
    }

    retire(ref) {
        const pending = this.settings.get_strv('pending-deletions');
        return !ref || pending.includes(ref) ||
            (this.settings.set_strv('pending-deletions', [...pending, ref]) &&
                this.settings.get_strv('pending-deletions').includes(ref));
    }

    forget(ref) {
        const remaining = this.settings.get_strv('pending-deletions').filter(r => r !== ref);
        return this.settings.set_strv('pending-deletions', remaining) &&
            !this.settings.get_strv('pending-deletions').includes(ref);
    }

    async cleanup(unlock = false, cancel = null) {
        const settings = this.settings;
        // If queueing failed, session-ref is the only durable deletion handle.
        if (settings.get_string('recovery') === 'deleting') {
            if (!this.retire(settings.get_string('session-ref')) ||
                !settings.set_string('session-ref', '') || !settings.set_string('recovery', ''))
                return false;
        }
        const pending = settings.get_strv('pending-deletions');
        if (!pending.length)
            return true;
        try {
            const store = await this.backend.open(unlock, cancel);
            if (!store)
                return false;
            for (const ref of pending) {
                if (!settings.get_strv('pending-deletions').includes(ref))
                    continue;
                if (settings.get_string('session-ref') === ref &&
                    !settings.set_string('session-ref', ''))
                    return false;
                await store.remove(ref);
                if (!this.forget(ref))
                    return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    async signOut(reason = '') {
        const settings = this.settings;
        settings.set_boolean('connected', false);
        if (!this.retire(settings.get_string('session-ref')) ||
            !settings.set_string('session-ref', '')) {
            settings.set_string('recovery', 'deleting');
            return false;
        }
        settings.set_string('recovery', reason);
        return this.cleanup();
    }

    async save({user, secret, name, device}, previous, cancel) {
        const record = {version: 1, user, secret, name, device};
        if (!valid(record))
            return 'corrupt';
        const settings = this.settings;
        const ref = GLib.uuid_string_random();
        try {
            const store = await this.backend.open(false, cancel);
            if (!store)
                return 'locked';
            // Reserve rollback before creating a secret. A denied queue write
            // must leave the previous session intact and the candidate unwritten.
            if (settings.get_string('recovery') === 'deleting' || !this.retire(ref))
                return 'unavailable';
            const text = JSON.stringify(record);
            await store.write(ref, text);
            if (await store.read(ref) !== text || cancel.is_cancelled() ||
                activeRef(settings) !== previous || settings.get_string('recovery') === 'deleting' ||
                !settings.get_strv('pending-deletions').includes(ref))
                throw new Error();
            settings.set_boolean('connected', false);
            if (!this.retire(previous))
                throw new Error();
            if (!settings.set_string('session-ref', ref)) {
                if (previous)
                    this.forget(previous);
                throw new Error();
            }
            if (!this.forget(ref)) {
                settings.set_string('recovery', 'deleting');
                return 'unavailable';
            }
        } catch {
            await this.cleanup();
            return 'unavailable';
        }
        settings.set_string('recovery', '');
        settings.set_boolean('connected', true);
        // Publication is the commit point. Cleanup may finish after Preferences
        // closes; pending references remain visible until deletion succeeds.
        this.cleanup();
        return 'ok';
    }
}
