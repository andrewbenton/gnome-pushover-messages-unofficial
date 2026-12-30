// Run from the repository root with node tests/diagnostics.js. No live GI or network.
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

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
            check(args[0] === expected[i], `expected ${expected[i]}`);
        }
        records.length = 0;
    }

    const settings = {
        get_boolean: key => key === 'debug' ? debug : key === 'connected',
        get_string: () => '',
    };
    const requests = [];
    const replies = [];
    const reply = (data, http = 200) => replies.push({body: JSON.stringify(data), http});
    const request = (type, url, form) => ({type, url, form, add_flags() {}});
    const Soup = {
        Status: {OK: 200}, MessageFlags: {},
        Message: {new: request, new_from_encoded_form: request},
        form_encode_hash: form => form,
        Session: class {
            send_and_read_async(req, priority, cancel, callback) {
                requests.push(req);
                const result = replies.shift();
                if (result.throws === 'send')
                    failTransport();
                req.status_code = result.http;
                callback(this, result);
            }
            send_and_read_finish({body, throws}) {
                return {get_data: throws === 'read' ? failTransport : () => new TextEncoder().encode(body)};
            }
            send_and_read(req) {
                req.status_code = 200;
                return {get_data: () => []};
            }
        },
    };
    const globals = {
        Soup, TextDecoder, activeRef: () => 'ref',
        console: new Proxy({}, {get: (_, key) => capture(`console.${key}`)}),
        log: capture('log'), logError: capture('logError'), print: capture('print'), printerr: capture('printerr'),
        GObject: {registerClass: cls => cls},
        Extension: class {}, PanelMenu: {Button: class {}},
        GLib: {Bytes: {new: data => data}},
        Gio: {
            FileCreateFlags: {},
            File: {new_for_path: () => ({query_exists: () => false, replace_contents: failTransport})},
        },
    };
    globals.present = load('lib/sessionStore.js', 'present', globals);
    const API = load('lib/api.js', 'PushoverAPI', globals);
    const Poller = load('lib/poller.js', 'Poller', globals);
    const Extension = load('extension.js', 'PushoverExtension', globals);
    const api = new API(settings);
    const extension = new Extension({});
    extension._settings = settings;
    extension.path = marker('path');
    check(extension.getCachedIcon(message.icon).endsWith(`${message.icon}.png`), 'icon path');
    expectLogs('===gnome-pushover-messages-unofficial===>Icon cache write failed');

    reply({errors: [email, password]}, 401);
    check((await api.login(email, password)).kind === 'credentials', 'failed login');
    expectLogs('Login: HTTP 401 rejected');
    check(requests[0].form.email === email && requests[0].form.password === password, 'login form');
    reply({status: 1, secret, id: user});
    const candidate = await api.login(email, password, marker('code'));
    check(candidate.secret === secret && candidate.user === user, 'login credentials');
    expectLogs('Login: HTTP 200 ok');

    for (const [response, kind, diagnostic] of [
        [{throws: 'send'}, 'offline', 'offline'],
        [{body: marker('malformed'), http: 500}, 'temporary', 'HTTP 500 temporary'],
        ...[{other: secret}, secret, {name: [`${device} already been taken`, marker('server')]}]
            .map(errors => [{body: JSON.stringify({status: 0, errors}), http: 400},
                errors.name ? 'conflict' : 'rejected', 'HTTP 400 rejected']),
    ]) {
        replies.push(response);
        check((await api.register(device, secret)).kind === kind, 'registration failure');
        expectLogs(`Device registration: ${diagnostic}`);
    }
    reply({status: 1, id: deviceID});
    check((await api.register(device, secret)).device === deviceID, 'registration');
    const form = requests.at(-1).form;
    check(!('force' in form) && form.os === 'O' && form.secret === secret && form.name === device,
        'registration parameters');
    expectLogs('Device registration: HTTP 200 ok');

    const post = () => api.httpRequest(url, {data: marker('form')}, null, url);
    reply({errors: privateValues}, 403);
    check((await post()).data.errors[0] === email, 'non-OK JSON');
    expectLogs('Request: HTTP 403 rejected');
    for (const http of [200, 502, secret, 123456789, 401.5]) {
        replies.push({http, body: marker('malformed') + secret});
        check((await post()).failure === 'malformed', 'unreadable response');
        const code = [200, 502].includes(http) ? ` HTTP ${http}` : '';
        expectLogs(`Request:${code} ${http >= 500 ? 'temporary' : 'malformed'}`);
    }
    Soup.Message.new = failTransport;
    check((await api.httpRequest(url)).kind === 'offline', 'request construction');
    Soup.Message.new = request;
    replies.push({throws: 'read'});
    check((await post()).kind === 'offline', 'read failure');
    expectLogs('Request: offline', 'Request: offline');

    const fetched = 'Message retrieval: HTTP 200 ok';
    const updated = 'Highest message update: HTTP 200 ok';
    const offline = 'Highest message update: offline';
    async function checkRetry(batch, appended = [], failedIndex = -1) {
        const notifications = [];
        const timers = [];
        const notify = (...args) => {
            if (notifications.length === failedIndex)
                failTransport();
            notifications.push(args);
        };
        const poller = new Poller(settings, null, api, notify, (_, callback) => timers.push(callback));
        const run = {ref: 'ref', record: {secret, device: deviceID}, seen: new Set(), delay: 7};
        poller.run = run;
        timers.push(() => poller.poll(run));
        const start = requests.length;
        const updates = () => requests.slice(start).filter(req => req.type === 'POST');
        const delivered = messages => JSON.stringify(notifications) ===
            JSON.stringify(messages.map(msg => [msg.title, msg.message, msg.icon, 'NORMAL']));
        async function tick(messages, update, ...logs) {
            reply({status: 1, messages});
            if (update)
                replies.push(update);
            await timers.shift()();
            check(timers.length === 1 && !replies.length, 'timer rearmed and responses consumed');
            expectLogs(fetched, ...logs);
        }

        await tick([...batch, null]);
        check(!notifications.length && !updates().length && !run.seen.size && !run.lastDeletedID,
            'invalid batch leaves delivery state unchanged');
        if (failedIndex >= 0) {
            await tick([...batch].reverse());
            check(delivered(batch.slice(0, failedIndex)) && run.seen.size === failedIndex &&
                !updates().length && !run.lastDeletedID, 'only successful notifications pending after throw');
            failedIndex = -1;
        }
        await tick(batch, {throws: 'send'}, offline);
        check(delivered(batch) && run.seen.size === batch.length && !run.lastDeletedID &&
            updates().length === 1 && updates()[0].form.message === batch.at(-1).id_str,
            'failed update remains pending');
        const update = updates()[0];
        check(update.url.endsWith(`/devices/${encodeURIComponent(deviceID)}/update_highest_message.json`) &&
            update.form.secret === secret, 'update parameters');

        const replay = [...batch, ...appended];
        const highest = replay.at(-1);
        await tick(replay, {http: 200, body: '{"status":"1"}'}, updated);
        check(delivered(replay) && !run.seen.size, 'retry delivers only missed messages');
        check(updates().length === 2 && updates()[1].form.message === highest.id_str &&
            run.lastDeletedID === highest.id_str, 'successful retry checkpoints the highest message');
        await tick([highest]);
        check(updates().length === 2 && delivered(replay), 'no repeat update or notification');
    }
    await checkRetry([message]);
    await checkRetry([message, second]);
    await checkRetry([message, second], [third]);
    await checkRetry([message, second], [], 0);
    await checkRetry([message, second, third], [], 1);
}

(async () => {
    await exercise(true);
    await exercise(false);
    console.log('Diagnostics tests passed (debug on and off)');
})().catch(() => {
    console.error(`Diagnostics tests failed: ${failure}`);
    process.exitCode = 1;
});
