// Live-edge settings for hls.js and the client-lag reading (aether-fm-ysrp). CLIENT lag only: how far this
// player plays behind the head of the stream, not how late the station airs against its schedule.
//
// Owner, 12-19: 5-8 s behind the stream is fine (like a broadcast delay); skip ahead when far behind.
// Owner, 12-26: short mid-song drops (a couple of seconds) on the web player: give it more buffer.
// - liveSyncDurationCount 4: start and re-sync 4 segments (24 s) behind the live edge. hls.js can only buffer
//   ahead up to the live edge, so this hold IS the forward buffer: 24 s instead of 18 s, +6 s behind live.
// - no liveMaxLatencyDurationCount (hls.js default: never seeks on its own for lag). Owner, 12-28: "skip ahead
//   during commercial breaks but never while playing music". decideSkip below makes that call (aether-fm-uq5v).
// - maxBufferHole 0.5 (default 0.1) and nudgeMaxRetry 5 (default 3): a small gap between appended segments is
//   jumped instead of stalling playback, and a stall is nudged past more times before hls.js gives up.
// - maxLiveSyncPlaybackRate 1 (hls.js default): never play faster than real time. Owner, 12-28: the 1.05 catch-up
//   (12-19) warbled, since the browser time-stretches to keep pitch. Drift is caught up only by the seek past 7.
// aether-fm-bcre (12-21): 2 / 3 was too tight for 6 s segments. The edge moves a whole segment at a time and is
// published 1-7 s late, so the owner's player sat at the skip point and rebuffered or skipped ~6 s about every
// 5 min. 3 / 6 skips only after a real stall; the lag is ~20-25 s until shorter segments land.
// Slow phone: an 18 s hold rides out one late segment; after a long stall playback resumes at the sync point
// (one skip) rather than staying behind.
//
// Classic script (no modules, no build): window.AetherLiveSync in the browser, module.exports in Node tests.
// Load before beacon.js / quality.js / app.js.

(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.AetherLiveSync = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var HLS_LIVE_CONFIG = {
        liveSyncDurationCount: 4,
        maxBufferHole: 0.5,
        nudgeMaxRetry: 5,
        maxLiveSyncPlaybackRate: 1,
    };

    // lagBehindHeadMs: milliseconds between now and the EXT-X-PROGRAM-DATE-TIME at the playhead
    // (hls.js playingDate). null when the stream carries no PDT.
    //   lagBehindHeadMs(Date.parse('2026-12-19T19:00:07.4Z'), new Date('2026-12-19T19:00:00Z')) === 7400
    function lagBehindHeadMs(nowMs, playingDate) {
        if (!playingDate || typeof playingDate.getTime !== 'function' || isNaN(playingDate.getTime())) {
            return null;
        }
        return nowMs - playingDate.getTime();
    }

    // aether-fm-uq5v. Lag here is hls.js's distance behind the LIVE EDGE (hls.latency), not now - PDT: the edge
    // itself sits a segment or so behind wall clock. breakAfterMs: past this (7 segments), skip at the next ad
    // break. ceilingMs: past this (9 segments), skip anyway: the playlists publish only 10 segments (60 s), and
    // past that hls.js would jump on its own wherever the playhead is. The target is hls.js's liveSyncPosition.
    var SKIP = {
        checkMs: 2000,
        breakAfterMs: 42000,
        ceilingMs: 54000,
        breakKinds: ['spot', 'imaging'],
    };

    function aired(items) {
        var out = [];
        (items || []).forEach(function (it) {
            var s = Date.parse(it.start);
            var e = Date.parse(it.end);
            if (it.source !== 'planned' && !isNaN(s) && !isNaN(e) && e > s) {
                out.push({ kind: it.kind || 'song', label: it.label, startMs: s, endMs: e });
            }
        });
        return out;
    }

    // True when something airs at t and every item there is an ad or imaging (no song, DJ, news or scene).
    function inBreak(list, t) {
        var here = list.filter(function (it) { return it.startMs <= t && t < it.endMs; });
        return here.length > 0 && here.every(function (it) { return SKIP.breakKinds.indexOf(it.kind) >= 0; });
    }

    // decideSkip: where to seek (wall-clock ms, as the PDT), or null to stay. playheadMs: PDT at the playhead;
    // lagMs: behind the live edge; syncPoint: PDT at hls.js's sync position; items: /timeline/recent items.
    //   lag 50 s, playhead in a spot, next song starts before the sync point: {targetMs: song start, reason: 'break'}
    //   lag 50 s under a song: null. lag 60 s anywhere: {targetMs: syncPoint, reason: 'ceiling'}.
    function decideSkip(playheadMs, lagMs, syncPoint, items) {
        var lag = lagMs;
        if (!(lag > SKIP.breakAfterMs) || !(syncPoint > playheadMs)) {
            return null;
        }
        if (lag > SKIP.ceilingMs) {
            return { targetMs: syncPoint, reason: 'ceiling' };
        }
        var list = aired(items);
        if (!inBreak(list, playheadMs)) {
            return null;
        }
        var next = list.filter(function (it) {
            return it.startMs > playheadMs && SKIP.breakKinds.indexOf(it.kind) < 0;
        }).sort(function (a, b) { return a.startMs - b.startMs; })[0];
        if (next && next.startMs <= syncPoint) {
            return { targetMs: next.startMs, reason: 'break' };
        }
        if (inBreak(list, syncPoint)) {
            return { targetMs: syncPoint, reason: 'break' };
        }
        return null;
    }

    // playheadMs: wall-clock ms (the PDT) of what the listener hears now, or null when the stream gives no PDT.
    // hls.js: playingDate. Native HLS (Safari): getStartDate() + currentTime.
    function playheadMs(hls, audio) {
        if (hls && hls.playingDate && !isNaN(hls.playingDate.getTime())) {
            return hls.playingDate.getTime();
        }
        if (audio && typeof audio.getStartDate === 'function') {
            var d = audio.getStartDate();
            if (d && !isNaN(d.getTime()) && d.getTime() > 0) {
                return d.getTime() + audio.currentTime * 1000;
            }
        }
        return null;
    }

    // nowPlayingAt: the label of the aired item at the playhead (a song wins over DJ talk under it), or null.
    // Owner 12-28: now playing follows the playhead, not the newest segment the server has published.
    function nowPlayingAt(items, ph) {
        if (ph === null || ph === undefined || !isFinite(ph)) {
            return null;
        }
        var here = aired(items).filter(function (it) { return it.startMs <= ph && ph < it.endMs && it.label; });
        var song = here.filter(function (it) { return it.kind === 'song'; })[0];
        var pick = song || here[here.length - 1];
        return pick ? pick.label : null;
    }

    return {
        HLS_LIVE_CONFIG: HLS_LIVE_CONFIG,
        lagBehindHeadMs: lagBehindHeadMs,
        SKIP: SKIP,
        decideSkip: decideSkip,
        playheadMs: playheadMs,
        nowPlayingAt: nowPlayingAt,
    };
});
