// Run from the repository root with node tests/diagnostics.js. No live GI or network.
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

const prefix = '===gnome-pushover-messages-unofficial===>';
const marker = key => `private/${key}+&`;
const email = marker('email') + '@example.invalid';
const password = marker('password');
const secret = marker('secret');
const user = marker('user');
const device = marker('device');
const deviceID = marker('deviceID');
const url = `https://example.invalid/${marker('path')}?key=${encodeURIComponent(marker('query'))}`;
const message = {
    id_str: '9876543210123456789', title: marker('title'), message: marker('body'),
    icon: marker('icon'), receipt: marker('receipt'), priority: marker('priority'), acked: marker('acked'),
};
const second = {...message, id_str: '9876543210123456790', title: marker('second')};
const third = {...message, id_str: '9876543210123456791', title: marker('third')};
const privateValues = [email, password, secret, user, device, deviceID, url, ...Object.values(message),
    second.id_str, second.title, third.id_str, third.title,
    ...['path', 'query', 'form', 'header', 'server', 'stack', 'malformed'].map(marker)];
const forbidden = privateValues.flatMap(value => [value, encodeURIComponent(value)]);

function failTransport() {
    const error = new Error(`${url} ${message.message}`);
    error.stack = marker('stack');
    throw error;
}

// Never include exception details, actual output or payloads in a test failure.
let failure = 'unexpected exception';
function check(ok, description) {
    if (!ok) {
        failure = description;
        throw new Error();
    }
}

function load(file, name, globals) {
    const source = readFileSync(file, 'utf8')
        .replace(/^import .*;$/gm, '')
        .replace(/^export (default )?/gm, '');
    const definition = runInNewContext(`${source}\n${name}`, {...globals}, {filename: file});
    check(typeof definition === 'function', `missing ${name}`);
    return definition;
}

async function exercise(debug) {
    const records = [];
    const capture = channel => (...args) => records.push({channel, args});
    function expectLogs(...expected) {
        if (!debug)
            expected = [];
        check(records.length === expected.length, `record count for ${expected[0] ?? 'debug off'}`);
        for (const [i, {channel, args}] of records.entries()) {
            check(channel === 'console.log' && args.length === 1 && typeof args[0] === 'string',
                'unexpected channel or arguments');
            check(!forbidden.some(value => args[0].includes(value)), 'private diagnostic');
            const text = expected[i];
            const bare = text === 'Success!' || text === 'Incomplete login attempt';
            check(args[0] === (bare ? text : prefix + text), `expected ${text}`);
        }
        records.length = 0;
    }

    const values = {email, password, deviceid: deviceID, devicename: 'old', connected: true, debug};
    const settings = {
        get_boolean: key => values[key], get_string: key => values[key],
        set_boolean: (key, value) => values[key] = value,
        set_string: (key, value) => values[key] = value,
    };
    const requests = [];
    const replies = [];
    const reply = (data, status = 200) => replies.push({body: JSON.stringify(data), status});
    const login = () => reply({secret, id: user});
    function request(type, url, form) {
        const headers = {};
        return {type, url, form, headers, request_headers: {append: (key, value) => headers[key] = value}};
    }
    const Soup = {
        MAJOR_VERSION: 3, MINOR_VERSION: 6, Status: {OK: 200},
        Message: {new: request, new_from_encoded_form: request},
        form_encode_hash: form => form,
        Session: class {
            send_and_read(req) {
                requests.push(req);
                const {status, body, throws} = replies.shift();
                if (throws === 'send')
                    failTransport();
                req.status_code = status;
                return {get_data: throws === 'read' ? failTransport : () => new TextEncoder().encode(body)};
            }
        },
    };
    const timers = [];
    let dialog;
    const globals = {
        Soup, TextDecoder, _: text => text,
        console: new Proxy({}, {get: (_, key) => capture(`console.${key}`)}),
        log: capture('log'), logError: capture('logError'), print: capture('print'), printerr: capture('printerr'),
        GObject: {
            registerClass: cls => cls,
            Object: class {
                constructor(...args) { this._init(...args); }
                _init() {}
            },
        },
        Extension: class {}, PanelMenu: {Button: class {}},
        GLib: {
            Bytes: {new: data => data}, SOURCE_REMOVE: false,
            timeout_add_seconds: (_, seconds, callback) => timers.push(callback),
        },
        Gio: {
            FileCreateFlags: {},
            File: {new_for_path: () => ({query_exists: () => false, replace_contents: failTransport})},
        },
        Adw: {
            PreferencesPage: class {},
            Toast: class { constructor({title}) { this.title = title; } },
        },
        Gtk: {
            ButtonsType: {}, ResponseType: {OK: 1},
            MessageDialog: class {
                add_button() {}
                connect(_, callback) { this.respond = callback; }
                show() { dialog = this; }
                hide() {}
            },
        },
    };
    const API = load('lib/api.js', 'PushoverAPI', globals);
    const Extension = load('extension.js', 'PushoverExtension', globals);
    const Page = load('preferences/generalPage.js', 'GeneralPage', globals);
    const api = new API(settings);
    const extension = new Extension({});
    extension._api = api;
    extension._settings = settings;
    extension._previousEnablementStatus = true;
    const notifications = [];
    extension.notify = (...args) => notifications.push(args);
    expectLogs('Loaded Soup version: 3.6');

    const loggedIn = ['Login: HTTP 200', 'Login: succeeded'];
    reply({errors: [email, password]}, 401);
    await extension._poll();
    expectLogs('Login: HTTP failure 401', 'Login: failed', 'Poll returned no result');
    check(requests[0].form.email === email && requests[0].form.password === password, 'login form');

    login();
    reply({messages: [message]});
    reply({status: 1});
    await extension._poll();
    expectLogs(...loggedIn, 'Message retrieval: HTTP 200', 'Message retrieval: received',
        'Highest message update: HTTP 200');
    check(api.poSecret === secret && api.poUserKey === user, 'login credentials');
    check(requests[2].url.endsWith(`?secret=${secret}&device_id=${deviceID}`), 'retrieval query');
    const update = requests[3];
    check(update.url.endsWith(`/devices/${deviceID}/update_highest_message.json`) &&
        update.form.message === message.id_str && update.form.secret === secret, 'update parameters');
    login();
    reply({messages: [message]});
    await extension._poll();
    expectLogs(...loggedIn, 'Message retrieval: HTTP 200', 'Message retrieval: duplicate');
    check(requests.length === 6 && api.lastID === message.id_str && api.lastDeletedID === message.id_str,
        'duplicate update suppression');
    check(JSON.stringify(notifications) === JSON.stringify([[message.title, message.message, message.icon]]),
        'original notification delivered once');

    async function checkRetry(batch, appended = []) {
        const retryApi = new API(settings);
        extension._api = retryApi;
        expectLogs('Loaded Soup version: 3.6');
        notifications.length = 0;
        const retryStart = requests.length;
        const updates = () => requests.slice(retryStart).filter(req => req.url === update.url);
        const delivered = messages => JSON.stringify(notifications) ===
            JSON.stringify(messages.map(msg => [msg.title, msg.message, msg.icon]));
        login();
        reply({messages: batch});
        replies.push({throws: 'send'});
        await extension._poll();
        expectLogs(...loggedIn, 'Message retrieval: HTTP 200', ...batch.map(() => 'Message retrieval: received'),
            'Highest message update: transport failure');
        check(delivered(batch) && retryApi.lastID === batch.at(-1).id_str &&
            retryApi.lastDeletedID === null && updates().length === 1 &&
            updates()[0].form.message === batch.at(-1).id_str, 'failed update remains pending');

        const replay = [...batch, ...appended];
        const highest = replay.at(-1);
        login();
        reply({messages: replay});
        reply({status: '1'});
        await extension._poll();
        check(delivered(replay), 'retry delivers only appended messages');
        expectLogs(...loggedIn, 'Message retrieval: HTTP 200', ...batch.map(() => 'Message retrieval: duplicate'),
            ...appended.map(() => 'Message retrieval: received'), 'Highest message update: HTTP 200');
        check(updates().length === 2 && updates()[1].form.message === highest.id_str &&
            retryApi.lastDeletedID === highest.id_str, 'successful retry checkpoints the highest message');

        login();
        reply({messages: [highest]});
        await extension._poll();
        expectLogs(...loggedIn, 'Message retrieval: HTTP 200', 'Message retrieval: duplicate');
        check(updates().length === 2 && delivered(replay), 'no repeat update or notification');
    }
    await checkRetry([message]);
    await checkRetry([message, second]);
    await checkRetry([message, second], [third]);

    const replayApi = new API(settings);
    extension._api = replayApi;
    expectLogs('Loaded Soup version: 3.6');
    notifications.length = 0;
    const start = requests.length;
    login();
    reply({messages: [message, second, null]});
    await extension._poll();
    check(notifications.length === 0 && requests.length === start + 2 &&
        replayApi.pendingMessageIDs.size === 0 && replayApi.lastID === null &&
        replayApi.lastDeletedID === null, 'aborted batch leaves delivery state unchanged');
    expectLogs(...loggedIn, 'Message retrieval: HTTP 200', 'Message retrieval: invalid response',
        'Poll returned no result');

    login();
    reply({messages: [message, second]});
    reply({status: 1});
    await extension._poll();
    check(JSON.stringify(notifications) === JSON.stringify([message, second].map(msg =>
        [msg.title, msg.message, msg.icon])), 'valid replay delivers both notifications exactly once');
    check(requests.length === start + 5 && requests.at(-1).url === update.url &&
        requests.at(-1).form.message === second.id_str && replayApi.lastDeletedID === second.id_str,
        'valid replay confirms the highest ID');
    expectLogs(...loggedIn, 'Message retrieval: HTTP 200', 'Message retrieval: received',
        'Message retrieval: received', 'Highest message update: HTTP 200');

    const post = () => api.httpRequest(url, 'POST', {data: marker('form')},
        {Authorization: marker('header')}, url);
    reply({errors: privateValues}, 403);
    check(post().errors[0] === email && requests.at(-1).headers.Authorization === marker('header'),
        'non-OK JSON and request headers');
    expectLogs('Request: HTTP failure 403');
    for (const status of [200, 502, secret, 123456789, 401.5]) {
        replies.push({status, body: marker('malformed') + secret});
        check(post() === null, 'unreadable response');
        const outcome = status === 200 ? 'HTTP 200' : status === 502 ? 'HTTP failure 502' : 'HTTP failure';
        expectLogs(`Request: ${outcome}`, 'Request: invalid response');
    }
    Soup.Message.new = failTransport;
    check(api.httpRequest(url) === null, 'request construction');
    Soup.Message.new = request;
    expectLogs('Request: transport failure');
    replies.push({throws: 'read'});
    check(post() === null, 'read failure');
    expectLogs('Request: transport failure');

    const page = new Page();
    const toasts = [];
    const entry = text => ({get_buffer: () => ({text})});
    const connect = name => page.testConnectivity(api, {add_toast: toast => toasts.push(toast.title)},
        entry(name), entry(email), entry(password), {set_active() {}});
    check(!connect(''), 'incomplete login');
    expectLogs('Incomplete login attempt');
    const prefsLogin = [...loggedIn, 'Success!'];
    const registrationFailed = 'Device registration: failed';
    for (const [response, diagnostics] of [
        [{throws: 'send'}, ['Device registration: transport failure']],
        [{body: marker('malformed'), status: 500},
            ['Device registration: HTTP failure 500', 'Device registration: invalid response']],
        [{body: JSON.stringify({errors: {other: secret}}), status: 400}, ['Device registration: HTTP failure 400']],
        [{body: JSON.stringify({errors: secret}), status: 400}, ['Device registration: HTTP failure 400']],
    ]) {
        login();
        replies.push(response);
        check(!connect(device) && toasts.pop() === 'Failed to register device.' && !dialog &&
            values.devicename === 'old' && values.deviceid === deviceID, 'generic registration failure');
        expectLogs(...prefsLogin, ...diagnostics, registrationFailed);
    }
    login();
    reply({errors: {name: [`${device} already been taken`, marker('server')]}}, 400);
    check(!connect(device) && dialog && toasts.at(-1).includes(device), 'name conflict dialog');
    expectLogs(...prefsLogin, 'Device registration: HTTP failure 400', registrationFailed);
    login();
    reply({status: 1, id: deviceID});
    check(dialog.respond(dialog, 1) && values.devicename === device && values.deviceid === deviceID,
        'forced registration');
    const form = requests.at(-1).form;
    check(form.force === 1 && form.secret === secret && form.name === device, 'registration parameters');
    expectLogs(...prefsLogin, 'Device registration: HTTP 200', 'Device registration: succeeded');

    extension._api = {poll: failTransport};
    await extension._poll();
    expectLogs('API poll failed');
    extension.path = marker('path');
    reply({});
    check(extension.getCachedIcon(message.icon).endsWith(`${message.icon}.png`), 'icon path');
    expectLogs('Icon cache write failed');
    async function tick() {
        check(timers.shift()() === false, 'remove fired timer');
        await new Promise(resolve => setImmediate(resolve));
        check(timers.length === 1 && !replies.length, 'timer rearmed and responses consumed');
    }

    const notify = extension.notify;
    extension._schedulePoll();
    for (const failedIndex of [0, 1]) {
        const batch = failedIndex === 0 ? [message, second] : [message, second, third];
        const scheduledApi = new API(settings);
        extension._api = scheduledApi;
        expectLogs('Loaded Soup version: 3.6');
        notifications.length = 0;
        extension.notify = (...args) => {
            if (notifications.length === failedIndex)
                failTransport();
            notify(...args);
        };
        const before = requests.length;
        login();
        reply({messages: batch});
        await tick();
        check(requests.length === before + 2 && scheduledApi.lastDeletedID === null,
            'no highest-message update after notification failure');
        check(notifications.length === failedIndex && scheduledApi.pendingMessageIDs.size === failedIndex &&
            (failedIndex === 0 || scheduledApi.pendingMessageIDs.has(message.id_str)),
            'only successful notifications pending after throw');
        expectLogs(...loggedIn, 'Message retrieval: HTTP 200',
            ...batch.slice(0, failedIndex + 1).map(() => 'Message retrieval: received'), 'Scheduled poll failed');

        extension.notify = notify;
        for (const retry of [false, true]) {
            login();
            reply({messages: batch});
            replies.push(retry ? {status: 200, body: '{"status":1}'} : {throws: 'send'});
            await tick();
            check(JSON.stringify(notifications) === JSON.stringify(batch.map(msg =>
                [msg.title, msg.message, msg.icon])), 'replay delivers failed and skipped notifications once');
            const highest = batch.at(-1).id_str;
            check(requests.at(-1).url === update.url && requests.at(-1).form.message === highest &&
                scheduledApi.lastDeletedID === (retry ? highest : null) &&
                scheduledApi.pendingMessageIDs.size === (retry ? 0 : batch.length),
                'confirm complete delivery only after successful update');
            expectLogs(...loggedIn, 'Message retrieval: HTTP 200',
                ...batch.map((_, i) => retry || i < failedIndex ?
                    'Message retrieval: duplicate' : 'Message retrieval: received'),
                retry ? 'Highest message update: HTTP 200' : 'Highest message update: transport failure');
        }
    }
}

(async () => {
    await exercise(true);
    await exercise(false);
    console.log('Diagnostics tests passed (debug on and off)');
})().catch(() => {
    console.error(`Diagnostics tests failed: ${failure}`);
    process.exitCode = 1;
});
