// Live-edge settings for hls.js and the client-lag reading (aether-fm-ysrp). CLIENT lag only: how far this
// player plays behind the head of the stream, not how late the station airs against its schedule.
//
// Owner, 12-19: 5-8 s behind the stream is fine (like a broadcast delay); skip ahead when far behind.
// Owner, 12-26: short mid-song drops (a couple of seconds) on the web player: give it more buffer.
// - liveSyncDurationCount 4: start and re-sync 4 segments (24 s) behind the live edge. hls.js can only buffer
//   ahead up to the live edge, so this hold IS the forward buffer: 24 s instead of 18 s, +6 s behind live.
// - liveMaxLatencyDurationCount 7: past 7 segments (42 s) behind, hls.js seeks back to the sync point. The
//   listener loses those seconds of audio instead of drifting further behind (default: never). It stays 3
//   segments inside the 10-segment published window.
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
        liveMaxLatencyDurationCount: 7,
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

    return { HLS_LIVE_CONFIG: HLS_LIVE_CONFIG, lagBehindHeadMs: lagBehindHeadMs };
});
