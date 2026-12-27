// Tests for js/request-line.js (aether-fm-tlm0.4). Run: node --test tests/
// The box runs end to end on a minimal fake DOM; fetch (the HTTP boundary) is the only thing replaced.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RL = require(path.join(__dirname, '..', 'js', 'request-line.js'));
const ROOT = path.join(__dirname, '..');
const API = 'https://api.radioaether.org';

// --- a minimal DOM: elements with children, text, attributes and click/submit listeners ---
function makeDoc() {
    const doc = {};
    doc.createElement = (tag) => {
        const n = {
            tagName: tag.toUpperCase(), ownerDocument: doc, children: [], className: '', attrs: {}, listeners: {},
            value: '', checked: false, disabled: false, hidden: false, _text: '',
            appendChild(c) { this.children.push(c); return c; },
            setAttribute(k, v) { this.attrs[k] = v; },
            addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
            fire(t) { (this.listeners[t] || []).forEach((f) => f({ preventDefault() {} })); },
            get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); },
            set textContent(v) { this._text = v; this.children = []; }
        };
        return n;
    };
    return doc;
}
function all(node, cls, out = []) {
    if ((' ' + node.className + ' ').includes(' ' + cls + ' ')) {
        out.push(node);
    }
    node.children.forEach((c) => all(c, cls, out));
    return out;
}
const one = (node, cls) => all(node, cls)[0];
const tick = () => new Promise((r) => setTimeout(r, 0));

const TEXT = {
    version: 'consent-2026-12-27.1',
    paragraphs: ['You must be 18 or older to send a message.', 'The DJs are fictional characters, voiced by AI.'],
    remember_me: 'Remember me.',
    help: 'Call or text 988. In an emergency, call 911.',
    ai_disclosure: 'Yes: the DJs are fictional characters voiced by AI.',
    consent: null
};
const SONGS = { songs: [{ slot_id: 'slot-1', airs_at: '2026-12-28T04:10:00Z', title: 'Fall Down', artist: 'Toad the Wet Sprocket' }] };

// A fake API: records every call, answers from `routes` ("METHOD path" -> [status, body]).
function fakeApi(routes) {
    const calls = [];
    const fetch = (url, opts) => {
        const key = (opts.method || 'GET') + ' ' + url.replace(API + '/request-line', '');
        calls.push({ key, body: opts.body ? JSON.parse(opts.body) : null, credentials: opts.credentials });
        const [status, body] = routes[key] || [404, {}];
        return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
    };
    return { fetch, calls };
}

test('the box stays hidden when the API has the request line off (404) or the listener is logged out (401)', async () => {
    for (const status of [404, 401]) {
        const host = makeDoc().createElement('section');
        await RL.attach(host, { apiBase: API, fetch: fakeApi({ 'GET /consent': [status, {}] }).fetch });
        assert.equal(host.hidden, true, String(status));
        assert.equal(host.children.length, 0);
    }
});

test('consent comes first, and nothing is accepted without the 18+ box', async () => {
    const api = fakeApi({ 'GET /consent': [200, TEXT] });
    const host = makeDoc().createElement('section');
    await RL.attach(host, { apiBase: API, fetch: api.fetch });
    assert.equal(host.hidden, false);
    assert.match(host.textContent, /18 or older/);
    assert.match(host.textContent, /voiced by AI/);
    one(host, 'rl-accept').fire('click');
    await tick();
    assert.deepEqual(api.calls.map((c) => c.key), ['GET /consent']);
    assert.match(one(host, 'rl-result').textContent, /18 or older/);
});

test('typed in the box: consent, then a message, reaches POST /request-line/messages with the cookie', async () => {
    const accepted = { ...TEXT, consent: { version: TEXT.version, air_words: true, remember_me: false, current: true } };
    const api = fakeApi({
        'GET /consent': [200, TEXT],
        'PUT /consent': [200, accepted],
        'GET /songs': [200, SONGS],
        'GET /messages': [200, { messages: [] }],
        'POST /messages': [201, { message_id: 7, status: 'received' }]
    });
    const host = makeDoc().createElement('section');
    await RL.attach(host, { apiBase: API, fetch: api.fetch });
    const checks = all(host, 'rl-check').map((l) => l.children[0]);
    checks[0].checked = true; // 18+
    checks[1].checked = true; // my words may air
    one(host, 'rl-accept').fire('click');
    await tick(); await tick();
    const put = api.calls.find((c) => c.key === 'PUT /consent');
    assert.deepEqual(put.body, { version: TEXT.version, adult: true, air_words: true, remember_me: false });

    assert.match(host.textContent, /988/, 'the help text is always visible');
    one(host, 'rl-body').value = '  Play something loud for the night shift  ';
    one(host, 'rl-name').value = 'Sam';
    one(host, 'rl-form').fire('submit');
    await tick(); await tick();
    const post = api.calls.find((c) => c.key === 'POST /messages');
    assert.deepEqual(post.body, { track: 'A', body: 'Play something loud for the night shift', on_air_name: 'Sam' });
    assert.equal(post.credentials, 'include');
    assert.match(one(host, 'rl-result').textContent, /station owner reads every message/);
});

test('a dedication-only listener gets no text box and requests a planned song', async () => {
    const consent = { ...TEXT, consent: { version: TEXT.version, air_words: false, remember_me: false, current: true } };
    const api = fakeApi({
        'GET /consent': [200, consent],
        'GET /songs': [200, SONGS],
        'GET /messages': [200, { messages: [] }],
        'POST /messages': [201, { message_id: 8, status: 'received' }]
    });
    const host = makeDoc().createElement('section');
    await RL.attach(host, { apiBase: API, fetch: api.fetch });
    await tick();
    assert.equal(one(host, 'rl-body'), undefined);
    assert.match(one(host, 'rl-song').textContent, /Toad the Wet Sprocket - Fall Down/);
    one(host, 'rl-song').value = 'slot-1';
    one(host, 'rl-town').value = 'Fremont';
    one(host, 'rl-form').fire('submit');
    await tick();
    assert.deepEqual(api.calls.find((c) => c.key === 'POST /messages').body, { track: 'B', town: 'Fremont', slot_id: 'slot-1' });
});

test("own messages list with \"Don't air it\" until scheduled", async () => {
    const consent = { ...TEXT, consent: { version: TEXT.version, air_words: true, remember_me: false, current: true } };
    const msgs = { messages: [
        { message_id: 1, track: 'A', body: 'hi', status: 'awaiting_owner', label: 'waiting for approval' },
        { message_id: 2, track: 'A', body: 'yo', status: 'scheduled', label: 'coming up' },
        { message_id: 3, track: 'A', body: null, status: 'help_shown', label: 'not aired', help: TEXT.help }
    ] };
    const api = fakeApi({ 'GET /consent': [200, consent], 'GET /songs': [200, SONGS], 'GET /messages': [200, msgs],
        'POST /messages/1/withdraw': [200, { status: 'withdrawn' }] });
    const host = makeDoc().createElement('section');
    await RL.attach(host, { apiBase: API, fetch: api.fetch });
    await tick(); await tick();
    const items = all(host, 'rl-item');
    assert.equal(items.length, 3);
    assert.equal(all(host, 'rl-withdraw').length, 1, 'only the one not yet scheduled');
    assert.match(items[2].textContent, /988/);
    one(host, 'rl-withdraw').fire('click');
    await tick();
    assert.ok(api.calls.some((c) => c.key === 'POST /messages/1/withdraw'));
});

test('messageBody trims and caps, and refuses empty or over-long messages', () => {
    assert.equal(RL.messageBody('A', { body: '   ' }), null);
    assert.equal(RL.messageBody('A', { body: 'x'.repeat(281) }), null);
    assert.equal(RL.messageBody('B', { slotId: '' }), null);
    assert.deepEqual(RL.messageBody('B', { slotId: 's', name: '  ' }), { track: 'B', slot_id: 's' });
});

test('wired: index.html loads the script and the box, and app.js attaches it after sign-in', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    assert.match(html, /<div id="request-line"[^>]*hidden/);
    assert.ok(html.indexOf('js/request-line.js') > 0 && html.indexOf('js/request-line.js') < html.indexOf('js/app.js'));
    assert.match(html, /css\/request-line\.css/);
    const auth = app.slice(app.indexOf('async function checkAuthStatus'), app.indexOf('function updateAuthUI'));
    assert.match(auth, /updateAuthUI\(true, user\);\s*attachRequestLine\(\);/, 'attached only on a successful /auth/me');
    assert.match(app, /RequestLine\.attach\(host, \{ apiBase: API_BASE \}\)/);
});
