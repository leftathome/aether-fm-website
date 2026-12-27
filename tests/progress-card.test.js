// Tests for js/progress-card.js (aether-fm-21gb.6). Run: node --test tests/
// The card runs end to end on a minimal fake DOM; fetch (the HTTP boundary) is the only thing replaced.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PC = require(path.join(__dirname, '..', 'js', 'progress-card.js'));
const ROOT = path.join(__dirname, '..');
const API = 'https://api.radioaether.org';

function makeDoc() {
    const doc = {};
    doc.createElement = (tag) => ({
        tagName: tag.toUpperCase(), ownerDocument: doc, children: [], className: '', attrs: {}, listeners: {},
        disabled: false, hidden: false, type: '', _text: '',
        focus() { doc.activeElement = this; },
        appendChild(c) { this.children.push(c); return c; },
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
        fire(t) { (this.listeners[t] || []).forEach((f) => f({ preventDefault() {} })); },
        get textContent() { return [this._text].concat(this.children.map((c) => c.textContent)).join(' ').trim(); },
        set textContent(v) { this._text = v; this.children = []; }
    });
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
const tick = async () => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); } };

const VIEW = {
    episodes: ['episode-zero', 'episode-one'],
    nodes: [
        { node: 0, episode: 'episode-zero', requires: [], heard: true, title: 'Sign-On' },
        { node: 1, episode: 'episode-zero', requires: [0], heard: false, hint: 'Come back in the evenings' },
        { node: 2, episode: 'episode-one', requires: [0], heard: false, hint: "Chloe knows what's next" }
    ]
};

function fakeApi(routes) {
    const calls = [];
    const fetch = (url, opts) => {
        const key = (opts.method || 'GET') + ' ' + url.replace(API + '/session/me/progress', '') ;
        calls.push({ key, body: opts.body ? JSON.parse(opts.body) : null, credentials: opts.credentials, headers: opts.headers || {} });
        const r = routes[key];
        if (r === 'network') {
            return Promise.reject(new Error('offline'));
        }
        const [status, body] = r || [404, {}];
        return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
    };
    return { fetch, calls };
}

function placeholderHost() {
    const host = makeDoc().createElement('div');
    host.textContent = 'Story progression tracking coming soon!';
    return host;
}

test('the placeholder stays when the API is off (404), logged out (401), busy (503) or unreachable', async () => {
    for (const answer of [[404, {}], [401, {}], [503, {}], 'network']) {
        const host = placeholderHost();
        await PC.attach(host, { apiBase: API, fetch: fakeApi({ 'GET ': answer }).fetch });
        assert.match(host.textContent, /coming soon/, String(answer));
    }
});

test('a 200 draws each episode: heard beats with their title, others with only their hint, in story order', async () => {
    const api = fakeApi({ 'GET ': [200, VIEW] });
    const host = placeholderHost();
    await PC.attach(host, { apiBase: API, fetch: api.fetch });
    assert.doesNotMatch(host.textContent, /coming soon/);
    const eps = all(host, 'pc-episode');
    assert.equal(eps.length, 2);
    assert.match(eps[0].textContent, /Episode Zero/);
    assert.match(eps[1].textContent, /Episode One/);
    const nodes = all(host, 'pc-node');
    assert.equal(nodes.length, 3);
    assert.match(nodes[0].textContent, /Heard: Sign-On/);
    assert.match(nodes[1].textContent, /Not heard yet\. Come back in the evenings/);
    assert.match(nodes[1].textContent, /after step 1/);
    assert.ok(nodes[1].className.includes('pc-unheard'));
    assert.equal(api.calls[0].credentials, 'include');
    assert.equal(one(host, 'pc-result').attrs['aria-live'], 'polite');
});

test('reset all asks first, then POSTs JSON with the cookie and redraws', async () => {
    const after = { episodes: VIEW.episodes, nodes: VIEW.nodes.map((n) => ({ ...n, heard: false, title: undefined })) };
    let gets = 0;
    const api = fakeApi({ 'POST /reset': [200, { reset: true }] });
    const fetch = (url, opts) => {
        if ((opts.method || 'GET') === 'GET') {
            gets++;
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(gets === 1 ? VIEW : after) });
        }
        return api.fetch(url, opts);
    };
    const host = placeholderHost();
    await PC.attach(host, { apiBase: API, fetch });
    const resets = all(host, 'pc-reset');
    const resetAll = resets[resets.length - 1];
    assert.match(resetAll.textContent, /Reset all progress/);
    assert.equal(one(resetAll, 'pc-confirm').hidden, true, 'no confirm until asked');
    one(resetAll, 'pc-reset-ask').fire('click');
    assert.equal(api.calls.length, 0, 'asking does not reset');
    assert.equal(one(resetAll, 'pc-confirm').hidden, false);
    one(resetAll, 'pc-confirm-yes').fire('click');
    await tick();
    assert.deepEqual(api.calls[0].body, { scope: 'all' });
    assert.equal(api.calls[0].credentials, 'include');
    assert.equal(api.calls[0].headers['Content-Type'], 'application/json');
    assert.equal(gets, 2, 'redrawn after the reset');
    assert.match(one(host, 'pc-result').textContent, /Your progress is reset/);
    assert.equal(host.ownerDocument.activeElement, one(host, 'pc-result'), 'focus moves to the result after the redraw');
    assert.equal(one(host, 'pc-result').attrs.tabindex, '-1');
    assert.equal(all(host, 'pc-heard').length, 0);
});

test('reset one episode sends its id; cancel sends nothing; a busy answer says try again', async () => {
    const api = fakeApi({ 'GET ': [200, VIEW], 'POST /reset': [503, {}] });
    const host = placeholderHost();
    await PC.attach(host, { apiBase: API, fetch: api.fetch });
    const ep0 = one(all(host, 'pc-episode')[0], 'pc-reset');
    one(ep0, 'pc-reset-ask').fire('click');
    one(ep0, 'pc-confirm-no').fire('click');
    assert.equal(api.calls.filter((c) => c.key === 'POST /reset').length, 0);
    assert.equal(host.ownerDocument.activeElement, one(ep0, 'pc-reset-ask'), 'cancel returns focus to its button');
    one(ep0, 'pc-reset-ask').fire('click');
    one(ep0, 'pc-confirm-yes').fire('click');
    await tick();
    const post = api.calls.find((c) => c.key === 'POST /reset');
    assert.deepEqual(post.body, { scope: 'episode', episode: 'episode-zero' });
    assert.match(one(host, 'pc-result').textContent, /try again/);
});

test('a 200 with a body that is not JSON leaves the placeholder', async () => {
    const host = placeholderHost();
    const fetch = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad')) });
    assert.equal(await PC.attach(host, { apiBase: API, fetch }), null);
    assert.match(host.textContent, /coming soon/);
});

test('helpers', () => {
    assert.equal(PC.episodeTitle('episode-zero'), 'Episode Zero');
    assert.equal(PC.episodeTitle(''), 'Other scenes');
    assert.equal(PC.nodeText({ heard: false }), 'Not heard yet.');
    assert.match(PC.resetResultText(401), /sign in/);
});

test('the profile page loads the card script before profile.js and gives the card its id', () => {
    const html = fs.readFileSync(path.join(ROOT, 'profile.html'), 'utf8');
    assert.ok(html.indexOf('js/progress-card.js') > 0 && html.indexOf('js/progress-card.js') < html.indexOf('js/profile.js'));
    assert.match(html, /id="progression-card"/);
    assert.match(fs.readFileSync(path.join(ROOT, 'js', 'profile.js'), 'utf8'), /ProgressCard\.attach\(document\.getElementById\('progression-card'\)/);
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'js', 'progress-card.js'), 'utf8'), /\.innerHTML/);
    // display:flex on .pc-confirm would override the hidden attribute (seen in the 12-27 screenshots).
    assert.match(fs.readFileSync(path.join(ROOT, 'css', 'progress-card.css'), 'utf8'), /\.pc-confirm\[hidden\][^{]*\{\s*display:\s*none/);
});
