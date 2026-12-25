// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function migrate(settings) {
    const legacy = ['password', 'email', 'deviceid'];
    const hadLegacy = legacy.some(key => settings.get_user_value(key) !== null);
    for (const key of legacy)
        settings.reset(key);
    const clean = legacy.every(key => settings.get_string(key) === '' &&
        settings.get_user_value(key) === null);
    // A failed retirement may have no queue entry. Only cleanup may release
    // this guard, even if the legacy settings are temporarily read-only.
    if (settings.get_string('recovery') === 'deleting') {
        settings.set_boolean('connected', false);
        return clean;
    }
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
                // Once dispatched, wait for creation to settle. Cancelling the
                // reply could let rollback run before the service creates it.
                await call(Secret.Item, 'create', collection, schema, attributes(ref),
                    label, value, Secret.ItemCreateFlags.NONE, null);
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

export function validName(name) {
    return typeof name === 'string' && /^[A-Za-z0-9_-]{1,25}$/.test(name);
}

// Native string parameters cannot round-trip NULs or lone UTF-16 surrogates.
export function present(value) {
    return typeof value === 'string' && value.trim() !== '' && !/[\u0000\uD800-\uDFFF]/u.test(value);
}

function valid(record) {
    return record?.version === 1 && validName(record.name) && ['user', 'secret', 'device'].every(key =>
        present(record[key]));
}

// Preferences and Shell may run in different processes. An exclusive Linux
// abstract socket bind acts as a nonblocking per-record lock. Never listen or
// send data; the kernel releases ownership even on process exit.
function claim(ref) {
    const id = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, ref, -1);
    const address = Gio.UnixSocketAddress.new_with_type(`pushover-session-${id}`,
        Gio.UnixSocketAddressType.ABSTRACT);
    const socket = Gio.Socket.new(Gio.SocketFamily.UNIX, Gio.SocketType.STREAM,
        Gio.SocketProtocol.DEFAULT);
    try {
        socket.bind(address, false);
        return socket;
    } catch {
        socket.close();
        return null;
    }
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
                    return {kind: 'ok', record, ref};
            } catch {
                // Never propagate parser diagnostics containing secret data.
            }
            return {kind: 'corrupt'};
        } catch {
            return {kind: 'unavailable'};
        }
    }

    async retry(result, cancel) {
        await this.cleanup(false, cancel);
        if (!cancel.is_cancelled() && result.kind === 'ok' &&
            result.ref === activeRef(this.settings) && this.settings.get_string('recovery')) {
            // Older sessions may have only the pause reason. Never discard
            // that evidence if we cannot preserve it through the retry.
            if (this.settings.get_string('recovery') === 'device' &&
                this.settings.get_string('rejected-device-ref') !== result.ref &&
                !this.settings.set_string('rejected-device-ref', result.ref))
                return;
            this.settings.set_string('recovery', '');
            this.settings.set_boolean('connected', true);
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
            let complete = true;
            for (const ref of pending) {
                const lock = claim(ref);
                if (!lock) {
                    complete = false;
                    continue;
                }
                try {
                    // The snapshot may predate publication or another cleanup.
                    if (!settings.get_strv('pending-deletions').includes(ref))
                        continue;
                    if (settings.get_string('session-ref') === ref &&
                        !settings.set_string('session-ref', ''))
                        return false;
                    await store.remove(ref);
                    if (settings.get_string('rejected-device-ref') === ref)
                        settings.reset('rejected-device-ref');
                    if (!this.forget(ref))
                        return false;
                } finally {
                    lock.close();
                }
            }
            return complete;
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
        let lock;
        let reserved = false;
        try {
            const store = await this.backend.open(false, cancel);
            if (!store)
                return 'locked';
            // Reserve rollback before creating a secret. A denied queue write
            // must leave the previous session intact and the candidate unwritten.
            lock = claim(ref);
            if (!lock || cancel.is_cancelled() || settings.get_string('recovery') === 'deleting' ||
                !this.retire(ref))
                return 'unavailable';
            reserved = true;
            const text = JSON.stringify(record);
            await store.write(ref, text);
            if (cancel.is_cancelled() || await store.read(ref) !== text || cancel.is_cancelled() ||
                activeRef(settings) !== previous || settings.get_string('recovery') === 'deleting' ||
                !settings.get_strv('pending-deletions').includes(ref))
                throw new Error();
            if (settings.get_boolean('connected') || !this.retire(previous))
                throw new Error();
            if (!settings.set_string('session-ref', ref) || settings.get_string('session-ref') !== ref) {
                if (previous)
                    this.forget(previous);
                throw new Error();
            }
            if (!this.forget(ref)) {
                settings.set_string('recovery', 'deleting');
                return 'unavailable';
            }
        } catch {
            if (reserved) {
                // Restore any lost queue entry and roll back even on cancellation.
                this.retire(ref);
                try {
                    const rollback = await this.backend.open(false, null);
                    if (rollback) {
                        await rollback.remove(ref);
                        this.forget(ref);
                    }
                } catch {
                    this.retire(ref);
                }
            }
            return 'unavailable';
        } finally {
            // Flush the publication or rollback before cleanup can claim it.
            if (reserved)
                Gio.Settings.sync();
            lock?.close();
        }
        const enabled = activeRef(settings) === ref &&
            settings.set_string('recovery', '') && !settings.get_string('recovery') &&
            settings.set_boolean('connected', true) && settings.get_boolean('connected');
        // Publication is the commit point. Cleanup may finish after Preferences
        // closes; pending references remain visible until deletion succeeds.
        this.cleanup();
        return enabled ? 'ok' : 'saveFailed';
    }
}
