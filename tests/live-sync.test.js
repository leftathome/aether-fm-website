// Unit tests for js/live-sync.js (aether-fm-ysrp, CLIENT lag only). Run: node --test tests/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const LS = require(path.join(__dirname, '..', 'js', 'live-sync.js'));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('hls.js holds 4 segments, never seeks on its own, jumps small holes, never plays fast (owner 12-28)', () => {
    assert.deepEqual(LS.HLS_LIVE_CONFIG, {
        liveSyncDurationCount: 4,
        maxBufferHole: 0.5,
        nudgeMaxRetry: 5,
        maxLiveSyncPlaybackRate: 1,
    });
});

test('the skip point stays inside the published window (aether-fm-bcre, owner 12-26)', () => {
    // bed.m3u8 / the session playlist publish 10 segments (radio.liq segments=10, 6 s): a skip point at or past
    // the window's oldest segments would seek back onto segments the server has already dropped.
    const WINDOW_SEGMENTS = 10;
    assert.ok(LS.SKIP.ceilingMs <= (WINDOW_SEGMENTS - 1) * 6000, 'ceiling must stay inside the 60 s window');
});

test('the skip point leaves room for the edge sawtooth (aether-fm-bcre)', () => {
    // 12-21: with a 2-segment hold and a 3-segment skip point, the owner's player sat 16-24 s behind the head
    // on 6 s segments and rebuffered/skipped about every 5 min. The live edge alone moves in whole segments
    // and is published 1-7 s late, so the skip point must sit at least 3 segments past the hold.
    const c = LS.HLS_LIVE_CONFIG;
    assert.ok(c.liveSyncDurationCount >= 3, 'a hold under 3 segments drains on one late segment');
    assert.ok(LS.SKIP.breakAfterMs / 6000 - c.liveSyncDurationCount >= 3,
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

// aether-fm-uq5v (owner 12-28): skip ahead only in an ad break, never under music, DJ talk or a scene.
const T0 = Date.parse('2026-12-28T12:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const item = (kind, s, e) => ({ kind, label: kind + '@' + s, start: at(s), end: at(e), source: 'actual' });
// timeline: song 0-200, spot 200-230, imaging 230-235, song 235-400
const ITEMS = [item('song', 0, 200), item('spot', 200, 230), item('imaging', 230, 235), item('song', 235, 400)];
const now = (s) => T0 + s * 1000;
// edge = now, sync point = 24 s (the 4-segment hold) behind it
const ds = (n, ph, items) => LS.decideSkip(ph, n - ph, n - 24000, items);

test('uq5v: no skip under 42 s behind, even in a break', () => {
    assert.equal(ds(now(250), now(210), ITEMS), null);
});

test('uq5v: no skip in music, DJ talk or a scene until the ceiling', () => {
    assert.equal(ds(now(150), now(100), ITEMS), null, 'song');
    const dj = [item('song', 0, 200), item('dj', 90, 110)];
    assert.equal(ds(now(150), now(100), dj), null, 'DJ over a song');
    assert.equal(ds(now(150), now(100), [item('scene', 0, 200)]), null, 'scene');
    assert.equal(ds(now(150), now(100), [item('dj', 0, 200)]), null, 'DJ talk alone');
    assert.equal(ds(now(150), now(100), []), null, 'no timeline: no skip');
});

test('uq5v: in a break, skip to the first item after it when that is inside the sync point', () => {
    const d = ds(now(262), now(212), ITEMS); // lag 50, sync point 238: song starts 235
    assert.deepEqual(d, { targetMs: now(235), reason: 'break' });
});

test('uq5v: in a break whose end is not yet near, skip to the sync point if it is still in the break', () => {
    const d = ds(now(250), now(202), ITEMS); // lag 48, sync point 226 inside the spot
    assert.deepEqual(d, { targetMs: now(226), reason: 'break' });
});

test('uq5v: a break lands on the next item start, or on the sync point while still inside the break', () => {
    // playhead 205, now 252: lag 47, sync point 228
    const toDj = [item('spot', 200, 210), item('dj', 210, 300)];
    assert.deepEqual(ds(now(252), now(205), toDj), { targetMs: now(210), reason: 'break' });
    const long = [item('spot', 200, 230), item('song', 230, 400)];
    assert.deepEqual(ds(now(252), now(205), long), { targetMs: now(228), reason: 'break' });
});

test('uq5v: a song under the spot (talk-over) blocks the skip; a song starting inside the break is the boundary', () => {
    // playhead 205, now 252: lag 47, sync point 228
    const under = [item('spot', 200, 230), item('song', 190, 400)];
    assert.equal(ds(now(252), now(205), under), null, 'music under the playhead');
    const over = [item('spot', 200, 230), item('song', 225, 400)];
    assert.deepEqual(ds(now(252), now(205), over), { targetMs: now(225), reason: 'break' });
});

test('uq5v: past the 54 s ceiling, skip to the sync point wherever it is', () => {
    assert.deepEqual(ds(now(160), now(100), ITEMS), { targetMs: now(136), reason: 'ceiling' });
});

test('uq5v: planned slots never count as aired', () => {
    const planned = [{ kind: 'spot', start: at(200), end: at(230), source: 'planned' }];
    assert.equal(ds(now(255), now(205), planned), null);
});

test('wired (uq5v): app.js runs decideSkip on the hls.js playhead with the timeline items and logs it', () => {
    const app = read('js/app.js');
    assert.match(app, /AetherLiveSync\.decideSkip\(ph, hls\.latency \* 1000, ph \+ \(hls\.liveSyncPosition - audioPlayer\.currentTime\) \* 1000, timelineItems\)/);
    assert.match(app, /timelineItems = data\.items \|\| \[\];/);
    assert.match(app, /setInterval\(liveSkipTick, AetherLiveSync\.SKIP\.checkMs\)/);
    assert.match(read('js/quality.js'), /live_skips: state\.liveSkips/);
});

test('uq5v: no skip when the sync point is not ahead of the playhead', () => {
    assert.equal(LS.decideSkip(now(205), 60000, now(200), ITEMS), null);
});

// Now playing follows the playhead (owner 12-28): an item shows when the playhead crosses its start, not when
// the server publishes it.
test('now playing: an item the server has published but the playhead has not reached is not shown', () => {
    const items = [item('song', 0, 200), item('news', 200, 216), item('song', 216, 400)];
    assert.equal(LS.nowPlayingAt(items, now(199.5)), items[0].label);
    assert.equal(LS.nowPlayingAt(items, now(200)), items[1].label, 'the playhead crossed the news start');
    assert.equal(LS.nowPlayingAt(items, now(215.9)), items[1].label);
    assert.equal(LS.nowPlayingAt(items, now(216)), items[2].label);
});

test('now playing: the song wins over DJ talk under it; planned slots and gaps show nothing', () => {
    const items = [Object.assign(item('song', 0, 200), { label: 'A - Song' }), Object.assign(item('dj', 0, 20), { label: 'DJ: Song ID' })];
    assert.equal(LS.nowPlayingAt(items, now(10)), 'A - Song');
    assert.equal(LS.nowPlayingAt([{ kind: 'song', label: 'P', start: at(0), end: at(10), source: 'planned' }], now(5)), null);
    assert.equal(LS.nowPlayingAt(items, now(500)), null);
    assert.equal(LS.nowPlayingAt(items, null), null);
});

test('playhead PDT: hls.js playingDate, else native getStartDate + currentTime, else null', () => {
    assert.equal(LS.playheadMs({ playingDate: new Date(now(5)) }, null), now(5));
    const audio = { currentTime: 12.5, getStartDate: () => new Date(now(0)) };
    assert.equal(LS.playheadMs(null, audio), now(12.5));
    assert.equal(LS.playheadMs(null, { currentTime: 3, getStartDate: () => new Date(NaN) }), null);
    assert.equal(LS.playheadMs({ playingDate: null }, { currentTime: 3 }), null);
});

test('wired (now playing): the timeline, the caption and the media session all read the playhead PDT', () => {
    const app = read('js/app.js');
    assert.match(app, /const ph = isPlaying \? AetherLiveSync\.playheadMs\(hls, audioPlayer\) : null;/, 'timeline playhead');
    assert.match(app, /AetherLiveSync\.nowPlayingAt\(timelineItems, AetherLiveSync\.playheadMs\(hls, audioPlayer\)\)/);
    assert.match(app, /setInterval\(refreshNowPlaying, 1000\)/);
});
