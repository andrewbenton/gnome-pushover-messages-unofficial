// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {PushoverAPI} from '../lib/api.js';
import {activeRef, attributes, label, migrate, SessionStore} from '../lib/sessionStore.js';
import {SignIn} from '../lib/signIn.js';
import {Poller} from '../lib/poller.js';

if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('Run tests with GSETTINGS_BACKEND=memory');

let checks = 0;
function check(condition, description) {
    if (!condition)
        throw new Error(description);
    checks++;
}
const tick = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const settings = () => new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pushover'});
const email = 'Case+Test@example.org';
const password = 'Sentinel&+ =?#';
const secret = 'SentinelSecret+&/';
const user = 'SentinelUser';
const device = 'SentinelDevice/?';
const code = '001234';
const response = (data, http = 200) => ({http, body: JSON.stringify(data)});
const login = response({status: 1, id: user, secret});
const registered = response({status: 1, id: device});
const challenge = response({status: 0}, 412);
const conflict = response({status: 0, errors: {name: ['has already been taken']}}, 400);
const denied = response({status: 0, errors: [secret]}, 401);
const disabled = response({status: 0, errors: {device_id: ['disabled']}}, 400);
const ok = response({status: 1});
const empty = response({status: 1, messages: []});
const id = '9999999999999999999';
const batch = response({status: 1, messages: ['1', id].map(id_str =>
    ({id_str, message: password, title: email, receipt: secret}))});
const logs = [];

function fixture(...queue) {
    const s = settings();
    for (const key of s.settings_schema.list_keys())
        s.reset(key);
    s.set_boolean('debug', true);
    const records = new Map();
    const backend = {
        async open(unlock) {
            if (this.offline)
                throw new Error(secret);
            if (unlock)
                this.locked = false;
            return this.locked ? null : this;
        },
        async read(ref) {
            return this.badRead ? '{}' : records.get(ref) ?? null;
        },
        async write(ref, text) {
            if (this.failWrite)
                throw new Error(password);
            records.set(ref, text);
        },
        async remove(ref) {
            if (this.failDelete)
                throw new Error(secret);
            records.delete(ref);
        },
    };
    const store = new SessionStore(s, backend);
    const calls = [];
    const api = new PushoverAPI(s, async (url, form, cancel) => {
        calls.push({url, form, cancel});
        const next = queue.shift();
        if (!next)
            throw new Error(secret);
        return next;
    }, message => logs.push(message));
    const f = {s, records, backend, store, calls, queue, api, notices: [], emergencies: [], timers: []};
    f.controller = new SignIn(s, store, api, state => f.state = state);
    f.start = () => f.controller.start(email, password, 'GNOME');
    f.shell = async (notify = (...args) => f.notices.push(args)) => {
        const other = settings();
        f.poller = new Poller(other, new SessionStore(other, backend), api,
            notify, (delay, callback) => {
                const timer = {delay, callback};
                f.timers.push(timer);
                return () => f.timers.splice(f.timers.indexOf(timer), 1);
            }, (...args) => f.emergencies.push(args));
        f.poller.start();
        await tick();
    };
    f.advance = async delay => {
        check(f.timers.length === 1 && f.timers[0].delay === delay, `one timer at ${delay}`);
        await f.timers.shift().callback();
    };
    return f;
}

function noLeaks(f) {
    const values = f.s.settings_schema.list_keys().map(k => f.s.get_value(k).print(false));
    const observable = JSON.stringify([logs, values, label, attributes(activeRef(f.s))]);
    for (const value of [password, email, user, secret, device, code])
        check(!observable.includes(value), 'credentials excluded from metadata, settings and logs');
}

async function authTests() {
    const invalidPassword = fixture();
    await invalidPassword.controller.start(email, 'pass\0word', 'GNOME');
    check(invalidPassword.state === 'incomplete' && !invalidPassword.calls.length, 'no truncated login');
    const otherLogin = response({status: 1, id: 'other', secret: 'new'});
    const bytes = new TextEncoder().encode(response({status: 1, id: 'B?2', secret}).body);
    bytes[bytes.indexOf(0x3f)] = 0xff;
    const invalidUtf8 = {http: 200, body: bytes};
    const malformedLogin = fixture(invalidUtf8);
    await malformedLogin.start();
    check(malformedLogin.state === 'malformed' && malformedLogin.calls.length === 1,
        'reject invalid UTF-8 before registration');
    for (const bad of [invalidUtf8, null, response(null), response('error'), {http: 200, body: '{'},
        ...[null, 3, ' ', 'a\0b', '\ud800', '\udfff'].map(id => response({status: 1, id}))]) {
        const switched = fixture(login, registered, otherLogin, bad, otherLogin,
            response({status: 1, id: 'replacement'}), batch, ok);
        await switched.start();
        const ref = activeRef(switched.s);
        const saved = switched.records.get(ref);
        const change = () => switched.controller.start('other@example.org', password, 'GNOME');
        await change();
        check(switched.state !== 'ok' && !switched.s.get_boolean('connected') &&
            activeRef(switched.s) === ref && switched.records.get(ref) === saved &&
            switched.records.size === 1, 'failed change preserves previous session, paused');
        await change();
        await switched.shell();
        const query = Soup.form_decode(switched.calls[6].url.split('?')[1]);
        check(query.secret === 'new' && query.device_id === 'replacement' &&
            switched.calls[7].url.endsWith('/replacement/update_highest_message.json') &&
            switched.calls[7].form.secret === 'new', 'retry polls and acknowledges the new device');
        switched.poller.stop();
    }
    for (const invalid of ['', ' ', 'a\0b', '\udfff']) {
        const stale = fixture(login, registered, login, registered);
        await stale.start();
        const ref = activeRef(stale.s);
        stale.records.set(ref, JSON.stringify({...JSON.parse(stale.records.get(ref)), device: invalid}));
        await stale.shell();
        check(stale.calls.length === 2, 'never poll an invalid saved device');
        stale.poller.stop();
        await stale.start();
        check(stale.state === 'ok' && stale.calls.length === 4, 'replace invalid saved device');
    }
    for (const name of ['', 'a'.repeat(26), ' GNOME', 'A\n', 'a.b', 'é', null]) {
        const invalid = fixture();
        await invalid.controller.start(email, password, name);
        check(invalid.state === 'name' && !invalid.calls.length, 'reject invalid names before login');
    }
    const renamed = fixture(login, registered, login, registered);
    for (const name of ['A', 'a9_-'.padEnd(25, 'x')]) {
        await renamed.controller.start(email, password, name);
        check(renamed.state === 'ok' && renamed.calls.at(-1).form.name === name,
            'register each new valid name unchanged');
    }
    const f = fixture(challenge, denied, login, registered);
    await Promise.all([f.start(), f.start()]);
    check(f.state === 'challenge' && f.calls.length === 1, 'one challenge');
    check(!('twofa' in f.calls[0].form), 'initial form omits code');
    await f.controller.submit('000000');
    check(f.state === 'wrongCode' && f.calls.length === 2, 'no automatic code retry');
    await Promise.all([f.controller.submit(code), f.controller.submit(code)]);
    check(f.calls.length === 4 && f.state === 'ok', 'one registration');
    const form = f.calls[2].form;
    check(form.twofa === code && form.email === email && form.password === password, 'exact inputs');
    check(f.calls[3].form.name === 'GNOME' && f.calls[3].form.secret === secret, 'first default device');
    check(!f.controller.attempt && ![...f.records.values()][0].includes(password), 'discard password');
    noLeaks(f);
    f.queue.push(login);
    await f.start();
    check(f.calls.length === 5 && f.records.size === 1, 'same account and name reuse device');
    f.queue.push(response({status: 1, id: 'other', secret: 'other'}), registered);
    await f.start();
    check(f.calls.length === 7 && f.calls[6].form.secret === 'other', 'new account registers');

    for (const [reply, state] of [
        [denied, 'credentials'], [null, 'offline'], [{http: 500, body: secret}, 'temporary'],
        [{http: 200, body: secret}, 'malformed'], [response({status: 1, id: user, secret}, 412), 'malformed'],
        [response({status: 0, id: user, secret}), 'credentials'],
        ...[{secret}, {status: 1, secret}, {status: 1, secret, id: ' '},
            {status: 1, id: user, secret: ''}, {status: '1', secret, id: user}]
            .map(data => [response(data), 'malformed']),
    ]) {
        const failed = fixture(reply);
        await failed.start();
        check(failed.state === state && failed.calls.length === 1 && !failed.controller.attempt &&
            !activeRef(failed.s), `terminal ${state}`);
    }
    const malformed = fixture({http: 412, body: secret});
    const raw = await malformed.api.httpRequest('test', null, null);
    check(raw.http === 412 && raw.failure === 'malformed', 'retain HTTP on parse error');
    for (const reply of [challenge, conflict]) {
        const cancelled = fixture(...(reply === conflict ? [login, reply] : [reply]));
        await cancelled.start();
        cancelled.controller.cancel();
        await cancelled.controller.submit(code);
        await cancelled.controller.resolveConflict('Laptop');
        check(!activeRef(cancelled.s) && cancelled.calls.length === (reply === conflict ? 2 : 1),
            'cancel prompt');
    }
    {
        const c = fixture(login, conflict, registered);
        await c.start();
        check(c.state === 'conflict' && !c.controller.attempt.password, 'release password before conflict');
        await c.controller.resolveConflict('GNOME');
        await c.controller.resolveConflict('bad name');
        await c.controller.resolveConflict();
        check(c.state === 'conflict' && c.calls.length === 2,
            'require a different valid name before retrying');
        await c.controller.resolveConflict('Laptop');
        const retry = c.calls[2].form;
        check(c.calls.length === 3 && retry.secret === secret &&
            retry.name === 'Laptop' && !('force' in retry), 'registration only');
    }
    for (const reply of [response({status: 0, errors: 'oops'}), response({status: 1, id: ''}),
        response({status: 0, errors: {name: ['invalid']}})]) {
        const c = fixture(login, reply);
        await c.start();
        check(!activeRef(c.s) && !c.controller.attempt, 'registration failure never becomes ID');
    }
    let release;
    const closing = fixture(new Promise(resolve => release = resolve));
    const work = closing.start();
    await tick();
    closing.controller.cancel();
    release(login);
    await work;
    check(closing.calls[0].cancel.is_cancelled() && closing.calls.length === 1, 'ignore login after close');
}

async function storageTests() {
    const blocked = fixture();
    blocked.s.set_string('password', password);
    blocked.s.set_boolean('connected', true);
    const readOnly = {
        reset() {},
        get_user_value: key => blocked.s.get_user_value(key),
        get_string: key => blocked.s.get_string(key),
        set_string: (key, value) => blocked.s.set_string(key, value),
        set_boolean: (key, value) => blocked.s.set_boolean(key, value),
    };
    check(!migrate(readOnly) && !blocked.s.get_boolean('connected') &&
        blocked.s.get_string('recovery') === 'migration', 'failed cleanup stops service');
    check(migrate(blocked.s) && blocked.s.get_string('recovery') === 'signin',
        'retry migration after permissions restored');
    for (const prefsFirst of [true, false]) {
        const f = fixture();
        f.backend.locked = true;
        for (const key of ['email', 'password', 'deviceid'])
            f.s.set_string(key, password);
        f.s.set_boolean('connected', true);
        if (prefsFirst)
            migrate(f.s);
        await f.shell();
        migrate(f.s);
        check(!f.s.get_boolean('connected') && f.s.get_boolean('debug') && !f.calls.length,
            'migration in either order');
        noLeaks(f);
        f.poller.stop();
    }
    for (const flag of ['locked', 'offline', 'failWrite', 'badRead']) {
        const f = fixture(login, registered);
        f.backend[flag] = true;
        await f.start();
        check(!activeRef(f.s) && !f.s.get_boolean('connected') && !f.records.size, `fail closed: ${flag}`);
        check(f.calls.length === (['locked', 'offline'].includes(flag) ? 0 : 2), 'storage preflight');
    }
    for (const kind of ['locked', 'missing', 'corrupt']) {
        const f = fixture(login, registered);
        await f.start();
        f.s.set_string('password', password);
        migrate(f.s);
        check(!!activeRef(f.s) && f.s.get_boolean('connected'), 'preserve migrated reference');
        if (kind === 'locked')
            f.backend.locked = true;
        else if (kind === 'missing')
            f.records.clear();
        else
            f.records.set(activeRef(f.s), '{');
        await f.shell();
        check(f.s.get_string('recovery') === kind && !f.timers.length && f.calls.length === 2,
            `stop on ${kind}`);
        f.poller.stop();
    }
    for (const flag of ['locked', 'failDelete']) {
        const f = fixture(login, registered);
        await f.start();
        f.backend[flag] = true;
        check(!await f.store.signOut() && !activeRef(f.s) && f.records.size === 1, 'pending removal');
        f.backend.failDelete = false;
        check((await f.store.load(true)).kind === 'empty', 'unlock cannot restore retired record');
        check(await f.store.cleanup() && !f.records.size, 'cleanup after unlock');
    }
    for (const key of ['session-ref', 'connected']) {
        const dropped = fixture(login, registered);
        if (key === 'session-ref')
            dropped.s.set_string = () => true;
        else
            dropped.s.set_boolean = () => true;
        await dropped.start();
        check(dropped.state !== 'ok' && !dropped.s.get_boolean('connected'),
            `never report success after dropped ${key} write`);
    }
    {
        const f = fixture(login, registered, response({status: 1, id: 'other', secret: 'new'}),
            response({status: 1, id: 'replacement'}));
        await f.start();
        const original = activeRef(f.s);
        const saved = f.records.get(original);
        check(f.state === 'ok' && f.s.get_boolean('connected') && original && saved,
            'original session is connected and stored before replacement');

        const setString = f.s.set_string.bind(f.s);
        let candidate;
        f.s.set_string = (key, value) => {
            if (key === 'session-ref' && value) {
                candidate = value;
                return true;
            }
            return setString(key, value);
        };
        try {
            await f.controller.start('other@example.org', password, 'GNOME');
        } finally {
            f.s.set_string = setString;
        }

        check(candidate && candidate !== original, 'attempted to publish a new session reference');
        check(f.state === 'unavailable', 'dropped replacement reference reports storage failure');
        check(!f.s.get_strv('pending-deletions').length, 'rollback clears both deletion entries');
        check(!f.records.has(candidate), 'rollback removes the unpublished replacement');
        const originalPaused = () => !f.s.get_boolean('connected') &&
            f.s.get_string('session-ref') === original && activeRef(f.s) === original &&
            f.records.size === 1 && f.records.get(original) === saved;
        check(originalPaused(), 'rollback preserves only the original session, paused');
        check(await f.store.cleanup() && originalPaused(),
            'later cleanup leaves the original session intact and paused');
    }
    const deniedQueue = fixture(login, registered, login);
    await deniedQueue.start();
    const {s, records, backend, store} = deniedQueue;
    const original = activeRef(s);
    s.set_strv = () => false;
    await deniedQueue.start();
    check(deniedQueue.state === 'unavailable' && !s.get_boolean('connected') &&
        activeRef(s) === original && records.size === 1 && records.has(original),
        'denied replacement leaves only the previous session, paused');
    backend.locked = true;
    check(!await store.signOut() && !activeRef(s) && s.get_string('session-ref') === original &&
        s.get_string('recovery') === 'deleting', 'denied retirement retains a disabled deletion handle');
    check(!await store.cleanup(), 'empty queue cannot report success during denied retirement');
    s.set_string('password', password);
    s.reset = () => {};
    check(!migrate(s) && s.get_string('recovery') === 'deleting' && !activeRef(s),
        'failed legacy cleanup preserves denied sign-out');
    backend.locked = false;
    check((await store.load()).kind === 'empty', 'retired session stays unreadable during migration');
    backend.locked = true;
    await deniedQueue.shell();
    const restored = settings();
    check(migrate(restored) && !restored.get_string('password') &&
        restored.get_string('recovery') === 'deleting', 'successful migration preserves deletion');
    const restarted = new SessionStore(restored, backend);
    const result = await restarted.load(true);
    check(result.kind === 'empty' && records.size === 1,
        'unlock after restart cannot restore a session awaiting retirement');
    await restarted.retry(result, new Gio.Cancellable());
    await tick();
    check(!records.size && !s.get_string('session-ref') && !s.get_strv('pending-deletions').length &&
        !s.get_string('recovery'), 'retry retires and removes the retained secret');
    check(!s.get_boolean('connected') && !deniedQueue.poller.run && !deniedQueue.timers.length &&
        deniedQueue.calls.length === 3, 'Unlock / Retry never resumes retired session');
    deniedQueue.poller.stop();

    // Load a distinct module so Preferences and Shell cannot share JS guards.
    const dir = GLib.dir_make_tmp('pushover-store-XXXXXX');
    const copy = `${dir}/sessionStore.js`;
    let IndependentStore;
    try {
        const source = Gio.File.new_for_uri(import.meta.url).get_parent()
            .resolve_relative_path('../lib/sessionStore.js');
        GLib.file_set_contents(copy, GLib.file_get_contents(source.get_path())[1]);
        IndependentStore = (await import(GLib.filename_to_uri(copy, null))).SessionStore;
    } finally {
        GLib.unlink(copy);
        GLib.rmdir(dir);
    }
    check(IndependentStore !== SessionStore, 'independent cleanup module');

    const concurrent = fixture(login, registered);
    const cleaner = new IndependentStore(settings(), concurrent.backend);
    let verify, remove;
    const verification = new Promise(resolve => verify = resolve);
    const deletion = new Promise(resolve => remove = resolve);
    const removing = [];
    concurrent.backend.read = async ref => {
        const text = concurrent.records.get(ref);
        await verification;
        return text ?? null;
    };
    concurrent.backend.remove = async ref => {
        removing.push(ref);
        await deletion;
        concurrent.records.delete(ref);
    };
    const publishing = concurrent.start();
    await tick();
    const [reserved] = concurrent.s.get_strv('pending-deletions');
    check(concurrent.records.has(reserved), 'verification paused after creation');
    cleaner.retire('retired');
    concurrent.records.set('retired', '{}');
    const cleaning = cleaner.cleanup();
    await tick();
    check(removing.length === 1, 'cleanup started deletion before verification resumed');
    verify();
    await publishing;
    check(concurrent.state === 'ok' && activeRef(concurrent.s) === reserved,
        'publish while cleanup has a delayed deletion');
    remove();
    await cleaning;
    const restartedStore = new IndependentStore(settings(), concurrent.backend);
    const loaded = await restartedStore.load();
    check(loaded.kind === 'ok' && loaded.ref === reserved && loaded.record.device === device &&
        concurrent.s.get_boolean('connected'), 'published session survives cleanup and restart');
    check(removing.length === 1 && removing[0] === 'retired' && concurrent.records.size === 1 &&
        !concurrent.s.get_strv('pending-deletions').length, 'only retired record removed');

    for (const scenario of ['concurrent', 'consumed', 'delete denied']) {
        const delayed = fixture(login, registered);
        let release;
        const gate = new Promise(resolve => release = resolve);
        delayed.backend.write = async (ref, text) => {
            await gate;
            delayed.records.set(ref, text);
        };
        const saving = delayed.start();
        await tick();
        const [ref] = delayed.s.get_strv('pending-deletions');
        check(!!ref && !delayed.records.size, 'candidate reserved before delayed creation');
        delayed.controller.cancel();
        const other = new IndependentStore(settings(), delayed.backend);
        check(!await other.cleanup() && delayed.s.get_strv('pending-deletions').includes(ref),
            'concurrent cleanup defers in-flight creation');
        // Simulate an external queue edit during creation.
        if (scenario !== 'concurrent')
            check(other.forget(ref), 'simulate reservation consumed in another process');
        delayed.backend.failDelete = scenario === 'delete denied';
        release();
        await saving;
        check(!activeRef(delayed.s) && !delayed.s.get_boolean('connected') &&
            delayed.state === 'cancelled', 'late creation cannot publish after cancellation');
        check(delayed.backend.failDelete
            ? delayed.records.has(ref) && delayed.s.get_strv('pending-deletions').includes(ref)
            : !delayed.records.size && !delayed.s.get_strv('pending-deletions').length,
            'late creation is removed or queued despite concurrent cleanup');
        delayed.backend.failDelete = false;
        check(await other.cleanup() && !delayed.records.size, 'retry removes late creation');
    }

    const refusedRemoval = fixture(login, registered);
    await refusedRemoval.start();
    const write = refusedRemoval.s.set_strv.bind(refusedRemoval.s);
    refusedRemoval.s.set_strv = (key, refs) => refs.length > 0 && write(key, refs);
    check(!await refusedRemoval.store.signOut() && !refusedRemoval.records.size &&
        refusedRemoval.s.get_strv('pending-deletions').length === 1,
        'denied queue removal reports incomplete cleanup');
    check(await new SessionStore(settings(), refusedRemoval.backend).cleanup() &&
        !refusedRemoval.s.get_strv('pending-deletions').length, 'retry after secret already removed');

    const replacement = fixture(login, registered, login);
    await replacement.start();
    const previous = activeRef(replacement.s);
    const enqueue = replacement.s.set_strv.bind(replacement.s);
    replacement.s.set_strv = (key, refs) => !refs.includes(previous) && enqueue(key, refs);
    replacement.backend.failDelete = true;
    await replacement.start();
    const [candidate] = replacement.s.get_strv('pending-deletions');
    check(replacement.state === 'unavailable' && activeRef(replacement.s) === previous &&
        !replacement.s.get_boolean('connected') && replacement.records.has(candidate),
        'failed retirement during replacement retains rollback handle');
    replacement.backend.failDelete = false;
    check(await replacement.store.cleanup() && replacement.records.size === 1 &&
        replacement.records.has(previous), 'retry removes only the unpublished candidate');
}

async function deliveryTests() {
    const suppressed = {id_str: id, priority: -2, message: 'hidden', icon: 'hidden'};
    const first = {id_str: '1', priority: '-2', message: 'hidden'};
    const emergency = {id_str: '8', priority: 2, app: 'Alarm', message: 'fire', receipt: secret, acked: 0};
    const higher = {...emergency, id_str: '9', priority: '3', title: 'Alert', acked: 1};
    const ordinary = {id_str: '2', app: 'Mail', message: 'body', icon: 'mail'};
    const mixed = response({status: 1, messages: [
        suppressed, higher, emergency, first, ordinary,
        {...ordinary, id_str: '3', title: '', priority: '-1'},
        {...ordinary, id_str: '4', title: '   ', priority: 0},
        {...ordinary, id_str: '5', title: ' Inbox ', priority: 1},
        {id_str: '6', message: 'fallback', priority: '1x'},
        {...ordinary, id_str: '7', app: ' ', priority: 2.5},
    ]});
    const f = fixture(login, registered, mixed, null, mixed, ok);
    await f.start();
    await f.shell();
    const run = f.poller.run;
    check(JSON.stringify(f.notices) === JSON.stringify([
        ['Mail', 'body', 'mail', 'NORMAL'],
        ['Mail', 'body', 'mail', 'LOW'],
        ['Mail', 'body', 'mail', 'NORMAL'],
        [' Inbox ', 'body', 'mail', 'HIGH'],
        ['Pushover', 'fallback', undefined, 'NORMAL'],
        ['Pushover', 'body', 'mail', 'NORMAL'],
    ]), 'ordinary delivery preserves content, resolves titles and selects urgency');
    check(JSON.stringify(f.emergencies) === JSON.stringify([[emergency, 'Alarm'], [higher, 'Alert']]),
        'emergency dispatch retains receipt metadata and resolved title');
    check(f.calls.length === 4 && f.calls[3].form.message === id && !run.lastDeletedID &&
        run.seen.size === 10 && run.seen.has(id), 'failed update retains suppressed maximum and deliveries');
    await f.advance(14);
    check(f.calls.length === 6 && f.calls[5].form.message === id && run.lastDeletedID === id &&
        !run.seen.size && f.notices.length === 6 && f.emergencies.length === 2,
        'retry clears through suppressed maximum without duplicate delivery');
    f.poller.stop();

    const silent = fixture(login, registered, response({status: 1, messages: [first, suppressed]}), ok);
    await silent.start();
    await silent.shell();
    check(!silent.notices.length && !silent.emergencies.length && silent.calls.length === 4 &&
        silent.calls[3].form.message === id && silent.poller.run.lastDeletedID === id &&
        !silent.poller.run.seen.size, 'fully suppressed batch clears the device queue');
    silent.poller.stop();

    const interrupted = response({status: 1, messages: [suppressed, ordinary, first]});
    const retry = fixture(login, registered, interrupted, interrupted, ok);
    await retry.start();
    let attempts = 0;
    await retry.shell((...args) => {
        if (++attempts === 1)
            throw new Error('tray unavailable');
        retry.notices.push(args);
    });
    check(retry.calls.length === 3 && retry.poller.run.seen.size === 1 &&
        retry.poller.run.seen.has('1'), 'presentation failure stops before later suppression and update');
    await retry.advance(14);
    check(retry.notices.length === 1 && retry.calls[4].form.message === id &&
        retry.poller.run.lastDeletedID === id && !retry.poller.run.seen.size,
        'retry delivers the failed notification and processes remaining suppression');
    retry.poller.stop();
}

async function pollTests() {
    const managed = fixture(login, registered, empty, challenge);
    await managed.start();
    await managed.shell();
    const original = activeRef(managed.s);
    const write = managed.s.set_boolean.bind(managed.s);
    managed.s.set_boolean = (key, value) => key !== 'connected' && write(key, value);
    await managed.controller.start('other@example.org', password, 'Laptop');
    check(managed.state === 'pauseFailed' && !managed.controller.attempt &&
        managed.calls.length === 3 && managed.queue[0] === challenge,
        'denied pause blocks authentication before a second account challenge');
    check(managed.s.get_boolean('connected') && managed.timers.length === 1 &&
        activeRef(managed.s) === original, 'denied switch leaves only the original poller active');
    managed.poller.stop();

    const descending = response({status: 1, messages: ['9007199254740993', '9007199254740992', '99']
        .map(id_str => ({id_str, message: 'test'}))});
    const unordered = fixture(login, registered, descending, ok, descending);
    await unordered.start();
    await unordered.shell();
    check(unordered.calls[3].form.message === '9007199254740993' &&
        unordered.poller.run.lastDeletedID === '9007199254740993', 'first update uses exact maximum');
    await unordered.advance(7);
    check(unordered.calls.length === 5 && unordered.notices.length === 3, 'no repeated update or delivery');
    unordered.poller.stop();

    const f = fixture(login, registered, batch, null, batch, ok, empty, empty, empty);
    await f.start();
    await f.shell();
    const query = Soup.form_decode(f.calls[2].url.split('?')[1]);
    check(query.secret === secret && query.device_id === device, 'encoded query');
    check(f.calls[3].url.includes(encodeURIComponent(device)) && f.calls[3].form.message === id &&
        !f.poller.run.lastDeletedID, 'encoded update, preserve id_str');
    await f.advance(14);
    check(f.poller.run.lastDeletedID === id && f.notices.length === 2, 'retry update without duplicates');
    await f.advance(7);
    f.s.set_boolean('connected', false);
    check(!f.timers.length, 'pause cancels timer');
    f.s.set_boolean('connected', true);
    await tick();
    f.poller.stop();
    await f.shell();
    check(f.calls.length === 9 && f.calls.slice(2).every(c => !c.url.includes('login') &&
        !c.url.endsWith('devices.json')), 'zero authentication on resume and restart');
    f.poller.stop();
    noLeaks(f);

    const rejection = errors => response({status: 0, errors}, 400);
    for (const [failure, recovery] of [
        [denied, 'expired'],
        [disabled, 'device'],
        [response({status: 0}), 'rejected'],
        [rejection(['Too many sessions']), 'rejected'],
        [rejection({secret: ['temporarily unavailable']}), 'rejected'],
        [rejection(['Invalid session secret']), 'expired'],
        [rejection({secret: ['is invalid']}), 'expired'],
    ]) {
        for (const update of [true, false]) {
            const p = fixture(login, registered, ...(update ? [batch] : []), failure);
            await p.start();
            await p.shell();
            const count = p.calls.length;
            check(!p.timers.length && !p.s.get_boolean('connected') &&
                p.notices.length === (update ? 3 : 1), 'permanent stop with one warning');
            check(p.s.get_string('recovery') === recovery, `expected ${recovery} recovery`);
            check(recovery === 'expired'
                ? !activeRef(p.s) && p.records.size === 0
                : p.records.has(activeRef(p.s)), 'only discard on session rejection');
            p.poller.stop();
            await p.shell();
            check(p.calls.length === count && !p.timers.length, 'stopped across restart');
            p.poller.stop();
            if (failure === disabled) {
                p.queue.push(login, registered);
                await p.start();
                check(p.calls.length === count + 2, 're-register rejected device');
            }
        }
    }
    const unavailable = response({}, 503);
    for (const [recovered, ...retry] of [
        [false, unavailable],
        [false, batch, unavailable],
        [true, empty],
        [true, batch, ok],
    ]) {
        const p = fixture(login, registered, disabled, ...retry);
        await p.start();
        await p.shell();
        if (retry.length === 2)
            p.s.reset('rejected-device-ref'); // Upgrade from a pause reason alone.
        await p.store.retry(await p.store.load(true), new Gio.Cancellable());
        await tick();
        check(p.timers[0]?.delay === (recovered ? 7 : 14), 'retry polls the saved device');
        p.s.set_boolean('connected', false);
        p.poller.stop();
        p.queue.push(login, response({status: 1, id: 'replacement'}));
        await p.start();
        const saved = await p.store.load();
        check(p.state === 'ok' && saved.record.device === (recovered ? device : 'replacement') &&
            p.calls.filter(c => c.url.endsWith('devices.json')).length === (recovered ? 1 : 2),
            'same user and name reuse the device only after successful recovery');
    }

    const backoff = fixture(login, registered, null, response({}, 429), response({}, 503), empty, empty);
    await backoff.start();
    await backoff.shell();
    for (const delay of [14, 28, 56, 7])
        await backoff.advance(delay);
    backoff.poller.stop();

    let finishUpdate;
    const late = fixture(login, registered, batch, new Promise(resolve => finishUpdate = resolve));
    await late.start();
    await late.shell();
    await late.store.signOut();
    late.queue.push(login, registered, empty);
    await late.start();
    await tick();
    const replacement = activeRef(late.s);
    finishUpdate(denied);
    await tick();
    check(late.calls[3].cancel.is_cancelled() && replacement && activeRef(late.s) === replacement &&
        late.s.get_boolean('connected') && late.notices.length === 2 && late.timers.length === 1,
        'late update rejection cannot revoke replacement session');
    late.poller.stop();

    for (const action of ['disable', 'switch', 'signOut']) {
        let release;
        const stale = fixture(login, registered, new Promise(resolve => release = resolve));
        await stale.start();
        await stale.shell();
        if (action === 'disable')
            stale.poller.stop();
        else
            await stale.store.signOut();
        if (action === 'switch') {
            stale.queue.push(response({status: 1, id: 'other', secret: 'other'}),
                response({status: 1, id: 'new'}), empty);
            await stale.start();
            await tick();
            check(stale.calls[5].url.includes('secret=other'), 'new account only');
        }
        release(batch);
        await tick();
        check(stale.calls[2].cancel.is_cancelled() && !stale.notices.length &&
            stale.calls.length === (action === 'switch' ? 6 : 3) &&
            stale.timers.length === (action === 'switch' ? 1 : 0), 'ignore stale fetch');
        if (action !== 'disable')
            stale.poller.stop();
    }
}

await authTests();
await storageTests();
await deliveryTests();
await pollTests();
check(logs.length > 0, 'captured debug output');
print(`${checks} checks passed`);
