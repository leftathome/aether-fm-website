// Live-edge settings for hls.js and the client-lag reading (aether-fm-ysrp). CLIENT lag only: how far this
// player plays behind the head of the stream, not how late the station airs against its schedule.
//
// Owner, 12-19: 5-8 s behind the stream is fine (like a broadcast delay); skip ahead when far behind.
// - liveSyncDurationCount 2: start and re-sync 2 segments behind the live edge (hls.js default is 3).
// - liveMaxLatencyDurationCount 3: past 3 segments behind, hls.js seeks back to the sync point. The
//   listener loses those seconds of audio instead of drifting further behind (default: never).
// - maxLiveSyncPlaybackRate 1.05: small drift is eased out by playing up to 5% faster (default: never).
// Slow phone: a 2-segment hold is less buffer against a slow network, so a stall can come sooner; when it
// does, playback resumes at the sync point (a short gap) rather than staying behind.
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
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 3,
        maxLiveSyncPlaybackRate: 1.05,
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
