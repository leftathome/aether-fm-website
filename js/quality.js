// Aether FM - client-side playback quality telemetry (aether-fm-pynv).
//
// WHAT: watches an hls.js instance and the shared <audio> element and keeps a
// running tally of playback QUALITY - rebuffering, errors, startup latency,
// bitrate, and the resilience transitions app.js drives (session/bed/mp3
// downgrades, retries, climb-backs, aether-fm-bst7) - then beams a compact
// JSON report to POST ${API_BASE}/session/me/quality.
//
// WHY a client collector: the server can infer some of this from segment
// fetch logs, but rebuffering, startup latency and codec/bitrate switches are
// only visible from inside the player. Pairing this with the resilience work
// in app.js means an operator can tell "did aether-fm-bst7's climb-back
// actually help" from real listener sessions, not just log grepping.
//
// COUNTING MODEL (documented, deliberate choice - see brief "Deliverables"):
// counters are CUMULATIVE for one listening session (from "Start Listening"
// to "Stop Listening"), not deltas-since-last-report. Cumulative is simpler
// for the server to reason about (a report is a complete snapshot, order and
// drops don't matter) and matches sendBeacon-style fire-and-forget delivery
// where a report can be lost without corrupting the next one. app.js calls
// AetherQuality.reset() at the start of each listening session.
//
// DELIVERY: every ~30s while the media element is actively playing, AND
// immediately after any structured event (a downgrade, a climb-back attempt/
// success, a session retry) or a fatal hls.js error. This is best-effort and
// defensive throughout: the server-side endpoint may not exist yet (404) or
// may be temporarily down, and none of that may ever be allowed to affect
// playback. Every network call is wrapped and every callback swallows its
// own errors.
//
// LIMITATIONS (documented, best-effort):
//   - Startup latency and bitrate/level are only observable on the hls.js
//     rung. Native HLS (Safari) and the MP3 last-resort fallback still get
//     rebuffer/error/mode tracking via the shared <audio> element, but not
//     startup_ms or bitrate_bps.
//   - Rebuffering is measured off the <audio> element's waiting/playing
//     events rather than hls.js's BUFFER_STALLED_ERROR, specifically so it
//     works identically across all three playback rungs. BUFFER_STALLED_ERROR
//     is still counted in the errors breakdown (non-fatal, hls.js retries it
//     internally), just not double-counted as a second rebuffer signal.
//   - A hard page close/reload with no prior report loses whatever counters
//     accumulated since the last periodic tick. Acceptable for a quality
//     signal (not a billing signal); see beacon.js for the exact-completion
//     path that does need to survive that case.

(function () {
    'use strict';

    var API_BASE = 'https://api.radioaether.org';
    var QUALITY_URL = API_BASE + '/session/me/quality';
    var REPORT_INTERVAL_MS = 30000;

    // state is the cumulative snapshot beamed on every report. It survives
    // across engine swaps (session -> bed -> mp3 -> session, ...) within one
    // listening session so a report always reflects the whole session, not
    // just the currently-attached engine. reset() is the only thing that
    // zeroes it out (called by app.js at the start of a fresh listen).
    var state = freshState();
    var currentHls = null; // the attached hls.js instance, for its playingDate (aether-fm-ysrp)

    function freshState() {
        return {
            mode: null,           // 'hls-session' | 'hls-bed' | 'mp3' | null
            isPlaying: false,     // driven by the <audio> element, see attachMedia
            rebufferCount: 0,
            rebufferSeconds: 0,
            startupMs: null,      // latest measured engine-start latency
            errorCount: 0,
            fatalErrorCount: 0,
            errors: {},           // "<type>:<details>" -> count
            downgrades: {},       // event name (optionally ":<to>") -> count
            liveSkips: {},        // aether-fm-uq5v: 'break' | 'ceiling' -> count of catch-up seeks
            bitrateBps: null,
            level: null,
        };
    }

    // ---------------------------------------------------------------------
    // Reporting
    // ---------------------------------------------------------------------

    // lagNow reads the lag only from a live hls.js engine: on the mp3 rung, or after the engine was
    // destroyed, there is no playhead PDT to compare (null).
    function lagNow() {
        try {
            if (state.mode === 'mp3' || !currentHls || !currentHls.media) {
                return null;
            }
            return AetherLiveSync.lagBehindHeadMs(Date.now(), currentHls && currentHls.playingDate);
        } catch (e) {
            return null;
        }
    }

    // report POSTs the current cumulative snapshot. Swallows everything: a
    // 404 (endpoint not deployed yet), a network failure, or a thrown error
    // must never surface to the caller or the console-spam the listener.
    function report(reason) {
        if (!state.mode) {
            return; // nothing has attached yet - no playback session to report
        }
        var payload = {
            mode: state.mode,
            rebuffer_count: state.rebufferCount,
            rebuffer_seconds: Math.round(state.rebufferSeconds * 10) / 10,
            startup_ms: state.startupMs,
            error_count: state.errorCount,
            fatal_error_count: state.fatalErrorCount,
            errors: state.errors,
            downgrades: state.downgrades,
            bitrate_bps: state.bitrateBps,
            // aether-fm-ysrp: how far behind the stream head this player is (null without a PDT or hls.js)
            lag_behind_head_ms: lagNow(),
            live_skips: state.liveSkips,
            level: state.level,
            reason: reason,
            timestamp: new Date().toISOString(),
        };
        try {
            fetch(QUALITY_URL, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            }).catch(function () {
                /* swallow: best-effort, endpoint may not be deployed yet */
            });
        } catch (e) {
            /* swallow: best-effort - telemetry must never break playback */
        }
    }

    // Single page-lifetime timer, gated on state.isPlaying rather than being
    // created/destroyed per listening session - avoids any risk of stacking
    // duplicate intervals across repeated Start/Stop clicks or engine swaps.
    setInterval(function () {
        if (state.isPlaying) {
            report('periodic');
        }
    }, REPORT_INTERVAL_MS);

    // ---------------------------------------------------------------------
    // hls.js attachment (rebuffer/error/bitrate/startup signals)
    // ---------------------------------------------------------------------

    // attach wires collection onto a freshly-created hls.js instance. Called
    // every time app.js starts a new engine (startHlsJs), since hls.js gives
    // no way to re-target an existing instance at a new source without
    // destroying it first. All listeners are scoped to this hls instance and
    // are torn down automatically when app.js's stopEngine() calls
    // hls.destroy() - nothing here needs its own cleanup.
    function attach(hls, Hls, mode) {
        if (!hls || !Hls || !Hls.Events) {
            return;
        }
        state.mode = mode || state.mode;
        currentHls = hls;

        var loadStartTs = Date.now();
        var startupRecorded = false;

        hls.on(Hls.Events.ERROR, function (_evt, data) {
            try {
                var key = data.type + ':' + data.details;
                state.errors[key] = (state.errors[key] || 0) + 1;
                state.errorCount += 1;
                if (data.fatal) {
                    state.fatalErrorCount += 1;
                    report('fatal_error');
                }
            } catch (e) {
                /* swallow: best-effort */
            }
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, function (_evt, data) {
            try {
                var level = hls.levels && hls.levels[data.level];
                if (level && level.bitrate) {
                    state.bitrateBps = level.bitrate;
                }
                state.level = data.level;
            } catch (e) {
                /* swallow: best-effort */
            }
        });

        hls.on(Hls.Events.FRAG_BUFFERED, function () {
            try {
                if (!startupRecorded) {
                    startupRecorded = true;
                    state.startupMs = Date.now() - loadStartTs;
                }
                if (typeof hls.bandwidthEstimate === 'number' && hls.bandwidthEstimate > 0) {
                    state.bitrateBps = Math.round(hls.bandwidthEstimate);
                }
            } catch (e) {
                /* swallow: best-effort */
            }
        });
    }

    // setMode records the active playback mode when there is no hls.js
    // instance to attach() to - the MP3 last-resort fallback, and (for
    // completeness) the native-HLS Safari rung. Rebuffer/mode tracking still
    // works there via attachMedia(); startup/bitrate simply stay at their
    // last hls.js-observed values (or null if hls.js was never used).
    function setMode(mode) {
        state.mode = mode;
    }

    // ---------------------------------------------------------------------
    // <audio> element attachment (rebuffer + isPlaying, all playback rungs)
    // ---------------------------------------------------------------------

    var mediaAttached = false;

    // attachMedia wires rebuffer detection onto the shared <audio> element.
    // Call this ONCE (app.js does so from initializePlayer, at page load) -
    // the element is created once and reused across every engine swap, so
    // this does not need to be re-run per startHlsJs() call the way attach()
    // does. Guarded against double-attach for defensiveness.
    function attachMedia(audioEl) {
        if (mediaAttached || !audioEl) {
            return;
        }
        mediaAttached = true;

        var stallStartTs = null;

        audioEl.addEventListener('waiting', function () {
            // 'waiting' can re-fire while still stalled; only start the
            // clock and count the stall once per continuous stall.
            if (stallStartTs === null) {
                stallStartTs = Date.now();
                state.rebufferCount += 1;
            }
        });

        audioEl.addEventListener('playing', function () {
            state.isPlaying = true;
            if (stallStartTs !== null) {
                state.rebufferSeconds += (Date.now() - stallStartTs) / 1000;
                stallStartTs = null;
            }
        });

        audioEl.addEventListener('pause', function () {
            state.isPlaying = false;
            // A user-initiated (or stopEngine-driven) pause is not a stall;
            // do not count time spent paused as rebuffering.
            stallStartTs = null;
        });
    }

    // ---------------------------------------------------------------------
    // Structured events fed in from app.js's resilience logic (Part A)
    // ---------------------------------------------------------------------

    // recordEvent is the hook app.js calls on every resilience-state
    // transition (session retry, downgrade to bed/mp3, climb-back attempt or
    // success). Counted into the downgrades breakdown and beamed
    // immediately - these are exactly the moments an operator most wants a
    // fresh reading, not something worth waiting up to 30s for.
    function recordEvent(name, detail) {
        try {
            detail = detail || {};
            var key = detail.to ? name + ':' + detail.to : name;
            state.downgrades[key] = (state.downgrades[key] || 0) + 1;
        } catch (e) {
            /* swallow: best-effort */
        }
        report('event:' + name);
    }

    // liveSkip counts a catch-up seek by its reason (aether-fm-uq5v) and reports at once.
    function liveSkip(reason) {
        state.liveSkips[reason] = (state.liveSkips[reason] || 0) + 1;
        report('live_skip:' + reason);
    }

    // ---------------------------------------------------------------------
    // Session lifecycle
    // ---------------------------------------------------------------------

    // reset zeroes the cumulative counters for a fresh listening session.
    // isPlaying is intentionally left untouched - it tracks the live media
    // element state and will be corrected by the next playing/pause event.
    function reset() {
        var wasPlaying = state.isPlaying;
        state = freshState();
        state.isPlaying = wasPlaying;
    }

    // stop marks playback as no longer active so the periodic timer goes
    // quiet. Called explicitly by app.js on a user-initiated stop rather than
    // relying on the audio element's 'pause' event, because stopEngine()'s
    // src-removal + load() can discard the queued pause event (see app.js's
    // stopEngine comment) and leave isPlaying stuck true otherwise.
    function stop() {
        state.isPlaying = false;
    }

    window.AetherQuality = {
        attach: attach,
        attachMedia: attachMedia,
        setMode: setMode,
        event: recordEvent,
        liveSkip: liveSkip,
        reset: reset,
        stop: stop,
    };
})();
