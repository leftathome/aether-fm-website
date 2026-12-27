// Thumbs up on the card (aether-fm-hmt6.9). Run: node --test tests/
// The toggle test drives WhyCard.attach (what app.js calls) through a tiny fake DOM and a fake fetch.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const WC = require(path.join(__dirname, '..', 'js', 'why-card.js'));
const PLAY = '3f0c2d1e-0000-4000-8000-000000000001';

test('DJ lines, news and spots open a card only while ratings are on; scenes never', () => {
    const dj = 'stl-clip stl-k-dj stl-s-actual';
    assert.equal(WC.isCardItem('play:' + PLAY, dj), false, 'flag off: unchanged from today');
    assert.equal(WC.isCardItem('play:' + PLAY, dj, true), true);
    assert.equal(WC.isCardItem('play:' + PLAY, 'stl-clip stl-k-spot stl-s-actual', true), true);
    assert.equal(WC.isCardItem('play:' + PLAY, 'stl-clip stl-k-scene stl-s-actual', true), false);
    assert.equal(WC.isCardItem('slot:' + PLAY, 'stl-clip stl-k-dj stl-s-planned', true), false);
    assert.equal(WC.isCardItem('play:' + PLAY, 'stl-clip stl-k-song stl-s-actual', false), true);
});

test('upLine and thumbView', () => {
    assert.equal(WC.upLine(0), '');
    assert.equal(WC.upLine(1), '1 listener gave this a thumbs up.');
    assert.equal(WC.upLine(4), '4 listeners gave this a thumbs up.');
    assert.deepEqual(WC.thumbView('none'), { pressed: false, label: 'Thumbs up', next: 'up' });
    assert.equal(WC.thumbView('up').pressed, true);
    assert.equal(WC.thumbView('up').next, 'none');
});

function fakeDoc() {
    function node(tag) {
        const n = {
            tagName: tag, children: [], attrs: {}, listeners: {}, hidden: false, className: '', _text: '',
            parentNode: null,
            appendChild(c) { c.parentNode = n; n.children.push(c); return c; },
            insertBefore(c) { c.parentNode = n; n.children.push(c); return c; },
            setAttribute(k, v) { n.attrs[k] = String(v); },
            getAttribute(k) { return k in n.attrs ? n.attrs[k] : null; },
            addEventListener(t, f) { n.listeners[t] = f; },
            querySelector(sel) {
                const cls = sel.slice(1);
                for (const c of n.children) {
                    if ((' ' + c.className + ' ').includes(' ' + cls + ' ')) return c;
                }
                return null;
            },
            get textContent() { return n._text; },
            set textContent(v) { n._text = String(v); if (v === '') n.children = []; }
        };
        return n;
    }
    const doc = { createElement: node };
    const parent = node('div');
    const host = node('div');
    host.ownerDocument = doc;
    parent.appendChild(host);
    return { doc, host, parent };
}

function fakeFetch(calls, votes) {
    return (url, opts) => {
        calls.push({ url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
        const json = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
        if (url.endsWith('/why')) return json(200, { play_id: PLAY, kind: 'dj', sentences: ['A DJ line.'], ratings: { up: 2, days: 30 } });
        if (!opts || !opts.method) return json(200, { status: 'ok', value: votes.value, ratings: { up: 2, days: 30 } });
        votes.value = JSON.parse(opts.body).value;
        return json(201, { status: 'rated', value: votes.value, ratings: { up: votes.value === 'up' ? 3 : 2, days: 30 } });
    };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('logged in with ratings on: the card gets a toggle that POSTs up, then none', async () => {
    const { host, parent } = fakeDoc();
    const calls = [];
    const votes = { value: 'none' };
    const card = WC.attach(host, { apiBase: 'https://api', isLoggedIn: () => true, ratingsOn: () => true, fetch: fakeFetch(calls, votes) });
    await card.open(PLAY);
    await flush();
    const panel = parent.children.find((c) => c.className === 'why-card');
    const button = panel.children.find((c) => c.className === 'why-thumb');
    assert.ok(button, 'toggle rendered');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(panel.querySelector('.why-ups').textContent, '2 listeners gave this a thumbs up.');
    button.listeners.click();
    await flush(); await flush();
    assert.deepEqual(calls.slice(-1)[0], { url: 'https://api/timeline/item/' + PLAY + '/rating', method: 'POST', body: '{"value":"up"}' });
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(panel.querySelector('.why-ups').textContent, '3 listeners gave this a thumbs up.');
    button.listeners.click();
    await flush(); await flush();
    assert.equal(calls.slice(-1)[0].body, '{"value":"none"}');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
});

test('ratings off or logged out: no rating request and no toggle', async () => {
    for (const [loggedIn, on] of [[true, false], [false, true]]) {
        const { host, parent } = fakeDoc();
        const calls = [];
        const card = WC.attach(host, { apiBase: 'https://api', isLoggedIn: () => loggedIn, ratingsOn: () => on, fetch: fakeFetch(calls, { value: 'none' }) });
        await card.open(PLAY);
        await flush();
        assert.deepEqual(calls.map((c) => c.url), ['https://api/timeline/item/' + PLAY + '/why']);
        const panel = parent.children.find((c) => c.className === 'why-card');
        assert.equal(panel.children.find((c) => c.className === 'why-thumb'), undefined);
    }
});

test('a late rating answer for an older card never lands on the newer one', async () => {
    const { host, parent } = fakeDoc();
    const calls = [];
    const OTHER = '3f0c2d1e-0000-4000-8000-000000000002';
    let releaseFirst;
    const gate = new Promise((r) => { releaseFirst = r; });
    const base = fakeFetch(calls, { value: 'none' });
    const slowFirst = (url, opts) => (url.endsWith(PLAY + '/rating') && !(opts && opts.method)) ? gate.then(() => base(url, opts)) : base(url, opts);
    const card = WC.attach(host, { apiBase: 'https://api', isLoggedIn: () => true, ratingsOn: () => true, fetch: slowFirst });
    await card.open(PLAY);
    await card.open(OTHER);
    await flush();
    releaseFirst();
    await flush(); await flush();
    const panel = parent.children.find((c) => c.className === 'why-card');
    const buttons = panel.children.filter((c) => c.className === 'why-thumb');
    assert.equal(buttons.length, 1, 'only the current card gets a toggle');
    buttons[0].listeners.click();
    await flush();
    assert.equal(calls.slice(-1)[0].url, 'https://api/timeline/item/' + OTHER + '/rating');
});
