// Unit tests for js/live-sync.js (aether-fm-ysrp, CLIENT lag only). Run: node --test tests/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const LS = require(path.join(__dirname, '..', 'js', 'live-sync.js'));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('hls.js holds 2 segments, skips ahead past 3, eases small drift at 5%', () => {
    assert.deepEqual(LS.HLS_LIVE_CONFIG, {
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 3,
        maxLiveSyncPlaybackRate: 1.05,
    });
    assert.ok(LS.HLS_LIVE_CONFIG.liveMaxLatencyDurationCount > LS.HLS_LIVE_CONFIG.liveSyncDurationCount,
        'hls.js needs max latency above the sync point, or it never settles');
});

test('lag behind the stream head is now minus the playhead PDT', () => {
    const pdt = new Date('2026-12-19T19:00:00.000Z');
    assert.equal(LS.lagBehindHeadMs(Date.parse('2026-12-19T19:00:07.400Z'), pdt), 7400);
    assert.equal(LS.lagBehindHeadMs(Date.now(), null), null, 'no PDT on the stream: no reading');
    assert.equal(LS.lagBehindHeadMs(Date.now(), new Date(NaN)), null);
});

test('wired: app.js builds every hls.js player with the live config', () => {
    const app = read('js/app.js');
    assert.match(app, /new Hls\(Object\.assign\(\{\}, AetherLiveSync\.HLS_LIVE_CONFIG, \{/);
    assert.match(read('index.html'), /<script src="js\/live-sync\.js"><\/script>\s*\n\s*<script src="js\/beacon\.js">/);
});

test('wired: the quality report carries lag_behind_head_ms from the playhead', () => {
    const q = read('js/quality.js');
    assert.match(q, /lag_behind_head_ms: lagNow\(\)/);
    assert.match(q, /AetherLiveSync\.lagBehindHeadMs\(Date\.now\(\), currentHls && currentHls\.playingDate\)/);
    assert.match(q, /currentHls = hls;/, 'attach keeps the engine it was given');
});
