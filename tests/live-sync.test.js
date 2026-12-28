// Unit tests for js/live-sync.js (aether-fm-ysrp, CLIENT lag only). Run: node --test tests/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const LS = require(path.join(__dirname, '..', 'js', 'live-sync.js'));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('hls.js holds 4 segments, skips ahead only past 7, jumps small holes, never plays faster than real time (owner 12-28: warble)', () => {
    assert.deepEqual(LS.HLS_LIVE_CONFIG, {
        liveSyncDurationCount: 4,
        liveMaxLatencyDurationCount: 7,
        maxBufferHole: 0.5,
        nudgeMaxRetry: 5,
        maxLiveSyncPlaybackRate: 1,
    });
});

test('the skip point stays inside the published window (aether-fm-bcre, owner 12-26)', () => {
    // bed.m3u8 / the session playlist publish 10 segments (radio.liq segments=10, 6 s): a skip point at or past
    // the window's oldest segments would seek back onto segments the server has already dropped.
    const WINDOW_SEGMENTS = 10;
    assert.ok(LS.HLS_LIVE_CONFIG.liveMaxLatencyDurationCount <= WINDOW_SEGMENTS - 3);
});

test('the skip point leaves room for the edge sawtooth (aether-fm-bcre)', () => {
    // 12-21: with a 2-segment hold and a 3-segment skip point, the owner's player sat 16-24 s behind the head
    // on 6 s segments and rebuffered/skipped about every 5 min. The live edge alone moves in whole segments
    // and is published 1-7 s late, so the skip point must sit at least 3 segments past the hold.
    const c = LS.HLS_LIVE_CONFIG;
    assert.ok(c.liveSyncDurationCount >= 3, 'a hold under 3 segments drains on one late segment');
    assert.ok(c.liveMaxLatencyDurationCount - c.liveSyncDurationCount >= 3,
        'skip point too close to the hold: the player skips on ordinary jitter');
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
