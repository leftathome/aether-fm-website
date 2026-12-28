// Aether FM - Client-side JavaScript
//
// Playback (aether-fm-j4ds): HLS-first, three-rung engine ladder.
//   1. hls.js (vendored, MSE)      - Chrome/Firefox/Edge
//   2. native HLS (audio.src)      - Safari/iOS
//   3. Icecast MP3 (legacy mount)  - last resort only
// Anonymous listeners play the public shared bed; authenticated listeners play
// their personalised per-session manifest. Spec:
// docs/superpowers/specs/2026-07-04-hls-website-player-design.md (parent repo).

const API_BASE = 'https://api.radioaether.org';
const STREAM_URL = 'https://stream.radioaether.org/aether.mp3';           // MP3 last-resort fallback
const HLS_SESSION_URL = `${API_BASE}/session/me/playlist.m3u8`;           // authenticated
const HLS_BED_URL = 'https://stream.radioaether.org/segments/bed.m3u8';   // anonymous

// Resilience tuning (aether-fm-bst7): a session-manifest playlist load
// failure gets this many retries, with this backoff, before the player gives
// up and falls back to the bed; once on the bed/mp3, the climb-back timer
// re-attempts the session manifest at this interval for as long as the
// listener is still authenticated and still wants to be listening.
const SESSION_RETRY_LIMIT = 3;
const SESSION_RETRY_DELAYS_MS = [2000, 4000, 8000];
const CLIMB_BACK_INTERVAL_MS = 25000;

// Audio player
let audioPlayer = null;
let hls = null;               // hls.js instance when the MSE path is active
let isPlaying = false;
let isAuthenticated = false;  // set by checkAuthStatus before playback starts
let playbackMode = 'hls';     // 'hls' | 'mp3'

// Resilience state (aether-fm-bst7). See handleSessionPlaylistFailure,
// scheduleClimbBack and attemptClimbBack below for how these are used.
let sessionRetryCount = 0;    // consecutive session-manifest load failures
let sessionRetryTimer = null; // pending setTimeout for the next retry
let climbBackTimer = null;    // setInterval while stranded on bed/mp3
let climbBackInFlight = false;   // guards against overlapping climb-back attempts
let wasOnSessionPath = false;    // true once this listen has tried the session manifest
let userWantsPlayback = false;   // true between "Start Listening" and "Stop Listening"

// Initialize on page load
document.addEventListener('DOMContentLoaded', function() {
    initializePlayer();
    checkAuthStatus();
    fetchNowPlaying();

    // Set up event listeners
    document.getElementById('listen-btn').addEventListener('click', togglePlayback);
    document.getElementById('login-btn').addEventListener('click', loginWithGitHub);
    document.getElementById('logout-btn').addEventListener('click', logout);
    document.getElementById('profile-btn').addEventListener('click', goToProfile);

    // Update now playing every 30 seconds
    setInterval(fetchNowPlaying, 30000);

    // OS media controls (lock screen / notification shade)
    initMediaSessionControls();

    // Stream timeline (aether-fm-dt0y): replaces the single Now Playing line.
    initStreamTimeline();
});

function manifestUrl() {
    return isAuthenticated ? HLS_SESSION_URL : HLS_BED_URL;
}

function initializePlayer() {
    audioPlayer = new Audio();
    audioPlayer.preload = 'none';

    // Quality telemetry (aether-fm-pynv) attaches to the <audio> element ONCE
    // here - it is created once and reused across every engine swap, unlike
    // the per-hls.js-instance attach() called from startHlsJs below.
    if (window.AetherQuality) {
        AetherQuality.attachMedia(audioPlayer);
    }

    audioPlayer.addEventListener('loadstart', function() {
        console.log('Audio: Loading started');
    });

    audioPlayer.addEventListener('canplay', function() {
        console.log('Audio: Can play');
    });

    audioPlayer.addEventListener('playing', function() {
        console.log('Audio: Now playing');
        isPlaying = true;
        updatePlayButton();
    });

    audioPlayer.addEventListener('pause', function() {
        console.log('Audio: Paused');
        isPlaying = false;
        updatePlayButton();
    });

    // Element-level error diagnostics: once in MP3-fallback (or native-HLS)
    // mode this is the only error surface - hls.js is not in the loop there.
    // On the native-HLS rung, an error while authenticated is most likely a
    // rejected session manifest (Safari surfaces the 401 only here), so mirror
    // the hls.js path's downgrade-to-bed before giving up.
    audioPlayer.addEventListener('error', function() {
        console.error('Audio element error:', {
            mode: playbackMode,
            code: audioPlayer.error?.code,
            message: audioPlayer.error?.message
        });
        if (playbackMode === 'hls' && !hls && isAuthenticated) {
            console.warn('Native HLS error while authenticated; downgrading to anonymous bed');
            isAuthenticated = false;
            checkAuthStatus();
            reportQualityEvent('downgrade', { to: 'hls-bed', reason: 'native-hls-error' });
            if (window.AetherQuality) {
                AetherQuality.setMode('hls-bed');
            }
            audioPlayer.src = HLS_BED_URL;
            playCurrent();
            // NOTE (aether-fm-bst7 scope): deliberately NOT scheduling the
            // climb-back timer here. Unlike the hls.js rung there is no
            // MANIFEST_PARSED-equivalent signal on this branch to detect a
            // successful climb-back and stop the timer, so a periodic retry
            // here would keep reassigning audioPlayer.src every ~25s even
            // after a successful recovery, glitching otherwise-healthy
            // playback. Out of scope per the brief (native-HLS core behavior
            // unchanged); the listener falls back to a manual Stop/Start to
            // pick the session manifest back up on this rung.
        }
    });
}

// startPlayback wires the right engine for the current auth state and plays.
// This is the single "fresh listen" entry point (called once per Start
// Listening click, never from a retry/climb-back), so it is where resilience
// and quality-telemetry state gets zeroed for the new listening session.
function startPlayback() {
    sessionRetryCount = 0;
    clearSessionRetryTimer();
    stopClimbBack();
    wasOnSessionPath = false;
    userWantsPlayback = true;
    if (window.AetherQuality) {
        AetherQuality.reset();
    }

    const url = manifestUrl();
    if (window.Hls && Hls.isSupported()) {
        startHlsJs(url);
    } else if (audioPlayer.canPlayType('application/vnd.apple.mpegurl')) {
        console.log('HLS: native playback', url);
        playbackMode = 'hls';
        if (url === HLS_SESSION_URL) {
            wasOnSessionPath = true;
        }
        if (window.AetherQuality) {
            AetherQuality.setMode(url === HLS_SESSION_URL ? 'hls-session' : 'hls-bed');
        }
        audioPlayer.src = url;
        playCurrent();
    } else {
        fallbackToMp3('no HLS support');
    }
}

function startHlsJs(url) {
    stopEngine();
    playbackMode = 'hls';
    console.log('HLS: hls.js playback', url);
    mediaRecoveries = [];
    if (url === HLS_SESSION_URL) {
        wasOnSessionPath = true;
    }
    // Live-edge hold and skip-ahead (js/live-sync.js, aether-fm-ysrp).
    hls = new Hls(Object.assign({}, AetherLiveSync.HLS_LIVE_CONFIG, {
        // Credentials ONLY for the api host (spec section 3a): the public bed
        // host answers with Access-Control-Allow-Origin:* and browsers reject
        // credentialed fetches there. Origin equality (not prefix) so a
        // hostile manifest URI like api.radioaether.org.evil.example never
        // gets the cookie.
        xhrSetup: (xhr, requestUrl) => {
            try {
                xhr.withCredentials = new URL(requestUrl).origin === API_BASE;
            } catch {
                xhr.withCredentials = false;
            }
        },
    }));
    hls.on(Hls.Events.ERROR, onHlsError);
    hls.on(Hls.Events.MANIFEST_PARSED, () => onManifestParsed(url));
    if (window.AetherQuality) {
        AetherQuality.attach(hls, Hls, url === HLS_SESSION_URL ? 'hls-session' : 'hls-bed');
    }
    if (window.AetherBeacon && isAuthenticated) {
        AetherBeacon.attach(hls, Hls);
    }
    hls.loadSource(url);
    hls.attachMedia(audioPlayer);
}

// onManifestParsed fires once hls.js has successfully parsed the manifest it
// was pointed at. Beyond the existing playCurrent() kickoff, a successful
// parse of the SESSION manifest specifically is the signal that a retry
// (handleSessionPlaylistFailure) or a climb-back (attemptClimbBack) worked:
// clear the failure count and stop the climb-back timer so it does not keep
// polling once the listener is back on their personalised stream.
function onManifestParsed(url) {
    playCurrent();
    if (url !== HLS_SESSION_URL) {
        return;
    }
    sessionRetryCount = 0;
    if (climbBackTimer) {
        console.info('Climb-back succeeded: resumed the per-session manifest');
        reportQualityEvent('climb_back_success', {});
    }
    stopClimbBack();
}

// isPlaylistLoadFailure: manifest OR level details. In hls.js 1.5.x the initial
// load fails as MANIFEST_LOAD_*, but a live stream's ~6s playlist REFRESHES go
// through the level loader, so a mid-play 401 (the common expired-session
// shape) surfaces as LEVEL_LOAD_*. Both must downgrade. Safe for an authed
// listener: bed-host fetches are segments, whose failures are FRAG_* details.
function isPlaylistLoadFailure(details) {
    return details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
        details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
        details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
        details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT;
}

// onHlsError implements the recovery ladder (spec section 5, amended by
// aether-fm-bst7): non-fatal errors retry inside hls.js; a session-manifest
// playlist load failure while authenticated gets a bounded, backed-off retry
// of the SAME session manifest (handleSessionPlaylistFailure) before falling
// back to the anonymous bed - a genuinely expired session still ends up
// there, a transient blip recovers without ever leaving the session path;
// anything else fatal falls to MP3. Media errors get the hls.js-sanctioned
// bounded recovery: one recoverMediaError, then swapAudioCodec + recover,
// then MP3 - never an unbounded recover loop.
let mediaRecoveries = [];  // timestamps of recent fatal media recoveries

function onHlsError(_evt, data) {
    if (!data.fatal) return;
    console.warn('HLS fatal error:', data.type, data.details);
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        const status = data.response && data.response.code;
        if (isAuthenticated && isPlaylistLoadFailure(data.details)) {
            // A session-manifest playlist load failure (any status - a
            // network blip, a 5xx, a timeout, or a genuine 401/403) no
            // longer downgrades immediately (aether-fm-bst7): retry the
            // SAME session manifest a bounded number of times first, so a
            // transient hiccup recovers on the session path instead of
            // permanently stranding the listener on the bed.
            handleSessionPlaylistFailure(data.details, status);
            return;
        }
        fallbackToMp3(data.details);
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        const now = Date.now();
        mediaRecoveries = mediaRecoveries.filter(t => now - t < 30000);
        mediaRecoveries.push(now);
        if (mediaRecoveries.length === 1) {
            console.warn('Attempting hls.js media recovery');
            reportQualityEvent('media_error_recovery', { attempt: 1 });
            hls.recoverMediaError();
        } else if (mediaRecoveries.length === 2) {
            console.warn('Media error persists; swapping audio codec and recovering');
            reportQualityEvent('media_error_recovery', { attempt: 2, action: 'swap_codec' });
            hls.swapAudioCodec();
            hls.recoverMediaError();
        } else {
            fallbackToMp3('media error unrecoverable');
        }
    } else {
        fallbackToMp3(data.details);
    }
}

// handleSessionPlaylistFailure implements the bounded retry-before-downgrade
// ladder for a session-manifest playlist load failure (aether-fm-bst7). A
// single transient hiccup must not permanently strand an authenticated
// listener on the bed, so the SAME session manifest is retried with backoff
// before giving up. Only after the retries are exhausted do we fall back to
// the bed - and even then auth is re-verified via checkAuthStatus() rather
// than assumed dead, per the "never permanently poison isAuthenticated on a
// transient" rule: a run of network failures is not proof the session
// expired, only a confirmed rejection from the server is.
function handleSessionPlaylistFailure(details, status) {
    if (sessionRetryCount < SESSION_RETRY_LIMIT) {
        const delay = SESSION_RETRY_DELAYS_MS[sessionRetryCount];
        sessionRetryCount += 1;
        console.warn(`Session playlist load failed (${details}, status ${status}); retry ${sessionRetryCount}/${SESSION_RETRY_LIMIT} in ${delay}ms`);
        reportQualityEvent('session_retry', { attempt: sessionRetryCount, details, status });
        clearSessionRetryTimer();
        sessionRetryTimer = setTimeout(() => {
            sessionRetryTimer = null;
            // Re-check before actually retrying: playback may have been
            // stopped, or auth may already be known-lost, while this retry
            // was waiting out its backoff.
            if (userWantsPlayback && isAuthenticated) {
                startHlsJs(HLS_SESSION_URL);
            }
        }, delay);
        return;
    }

    // Retries exhausted. Downgrade to the bed now so the listener keeps
    // hearing something, and let checkAuthStatus (async, fire-and-forget -
    // matches the original design) correct isAuthenticated/UI based on
    // ground truth rather than assuming the retries prove the session dead.
    console.warn(`Session playlist still failing after ${SESSION_RETRY_LIMIT} retries (${details}, status ${status}); downgrading to the anonymous bed`);
    sessionRetryCount = 0;
    reportQualityEvent('downgrade', { to: 'hls-bed', reason: 'session-retries-exhausted', details, status });
    checkAuthStatus();
    startHlsJs(HLS_BED_URL);
    // The climb-back timer is what turns this from a one-way downgrade into
    // a self-healing one: it keeps re-checking auth and re-attempting the
    // session manifest for as long as the listener is (or may still be)
    // authenticated and still wants to be listening.
    scheduleClimbBack();
}

// clearSessionRetryTimer cancels a pending session-manifest retry, if any.
function clearSessionRetryTimer() {
    if (sessionRetryTimer) {
        clearTimeout(sessionRetryTimer);
        sessionRetryTimer = null;
    }
}

// scheduleClimbBack starts the periodic recovery timer that re-attempts the
// session manifest while the listener is stranded on the bed or MP3. Safe to
// call repeatedly - it is a no-op once a timer is already running, so every
// downgrade path can call it unconditionally without risking duplicate
// intervals (and therefore duplicate hls.js instances) stacking up.
function scheduleClimbBack() {
    if (climbBackTimer) {
        return;
    }
    console.info(`Climb-back scheduled: retrying the session manifest every ${CLIMB_BACK_INTERVAL_MS / 1000}s`);
    climbBackTimer = setInterval(attemptClimbBack, CLIMB_BACK_INTERVAL_MS);
}

// stopClimbBack cancels the periodic recovery timer. Called on a successful
// climb-back (onManifestParsed), on confirmed auth loss, and on a
// user-initiated stop - the three ways "stop trying to climb back" happens.
function stopClimbBack() {
    if (climbBackTimer) {
        clearInterval(climbBackTimer);
        climbBackTimer = null;
    }
}

// attemptClimbBack is the climb-back timer's tick handler (aether-fm-bst7,
// the core fix): re-check auth from the server, and if the listener is still
// authenticated and still wants to be listening, re-attempt the session
// manifest through the normal startHlsJs path (which tears down the current
// bed/mp3 engine first, so there is never more than one engine alive at
// once). climbBackInFlight guards against a slow checkAuthStatus() call
// overlapping with the next tick and firing two concurrent attempts.
async function attemptClimbBack() {
    if (climbBackInFlight) {
        return;
    }
    if (!userWantsPlayback) {
        stopClimbBack();
        return;
    }
    climbBackInFlight = true;
    try {
        console.info('Climb-back: re-checking auth before retrying the session manifest');
        await checkAuthStatus();
        if (!userWantsPlayback) {
            stopClimbBack();
            return;
        }
        if (!isAuthenticated) {
            console.info('Climb-back: auth confirmed lost; staying on the current fallback');
            reportQualityEvent('climb_back_auth_lost', {});
            stopClimbBack();
            return;
        }
        console.info('Climb-back: attempting to resume the per-session manifest');
        reportQualityEvent('climb_back_attempt', {});
        startHlsJs(HLS_SESSION_URL);
    } finally {
        climbBackInFlight = false;
    }
}

// reportQualityEvent forwards a structured resilience transition to the
// AetherQuality collector (aether-fm-pynv) if it loaded successfully. Purely
// optional and best-effort: every resilience decision above is made and
// acted on identically whether or not quality.js is present.
function reportQualityEvent(name, detail) {
    if (window.AetherQuality && typeof AetherQuality.event === 'function') {
        try {
            AetherQuality.event(name, detail || {});
        } catch (e) {
            /* swallow: quality telemetry must never affect playback */
        }
    }
}

// fallbackToMp3 is the last resort: the legacy Icecast mount, the same player
// behaviour the site had before HLS. Surfaced in the console and button text.
function fallbackToMp3(reason) {
    console.warn(`Falling back to MP3 stream (${reason})`);
    const previousMode = playbackMode;
    stopEngine();
    playbackMode = 'mp3';
    audioPlayer.src = STREAM_URL;
    reportQualityEvent('downgrade', { to: 'mp3', from: previousMode, reason });
    if (window.AetherQuality) {
        AetherQuality.setMode('mp3');
    }
    playCurrent();
    // Same climb-back safety net as the bed downgrade (aether-fm-bst7): only
    // worth polling if this listen ever touched the session manifest, so a
    // never-authenticated anonymous listener on MP3 does not get a wasted
    // recurring /auth/me poll. scheduleClimbBack() itself is idempotent.
    if (wasOnSessionPath) {
        scheduleClimbBack();
    }
}

function playCurrent() {
    audioPlayer.play().catch(err => {
        console.error('Playback error:', err);
        const btn = document.getElementById('listen-btn');
        btn.disabled = false;
        btn.textContent = 'Start Listening';
        alert(`Unable to start playback: ${err.message}\n\nTry clicking the button again.`);
    });
}

// stopEngine tears down whichever engine is active without touching UI state.
// The load() after removing src aborts any in-flight media fetch - without it
// a stopped MP3 listener keeps the Icecast connection open. It is also the
// single teardown point every engine-start path (startHlsJs, fallbackToMp3,
// a user-initiated stop) already routes through, so a pending session-retry
// timeout is cancelled here centrally rather than at each call site - a new
// engine (of any kind) about to start always supersedes it. The climb-back
// INTERVAL is deliberately NOT cleared here: a climb-back attempt itself
// calls startHlsJs() -> stopEngine() to tear down the bed/mp3 engine before
// trying the session manifest, and clearing the interval here would cancel
// the very recovery timer that is in the middle of using it.
function stopEngine() {
    clearSessionRetryTimer();
    if (hls) {
        hls.destroy();
        hls = null;
    }
    audioPlayer.removeAttribute('src');
    audioPlayer.load();
}

function togglePlayback() {
    console.log('Toggle playback clicked. Current state:', isPlaying ? 'playing' : 'stopped');

    if (!audioPlayer) {
        console.error('Audio player not initialized');
        return;
    }

    if (isPlaying) {
        console.log('Stopping playback');
        audioPlayer.pause();
        stopEngine();
        // A user-initiated stop is the other place (besides a confirmed auth
        // loss) that must cancel the climb-back timer and stop retrying -
        // there is no "session" to climb back to once the listener has
        // pressed Stop.
        stopClimbBack();
        userWantsPlayback = false;
        sessionRetryCount = 0;
        if (window.AetherQuality) {
            AetherQuality.stop();
        }
        // Flip state here, not in the 'pause' event handler: stopEngine()'s
        // load() discards the queued pause event (HTML media load algorithm
        // drops pending media events), so relying on it leaves the button
        // stuck on "Stop Listening".
        isPlaying = false;
        updatePlayButton();
    } else {
        console.log('Starting playback');
        const btn = document.getElementById('listen-btn');
        btn.disabled = true;
        btn.textContent = 'Connecting...';
        startPlayback();
    }
}

function updatePlayButton() {
    const btn = document.getElementById('listen-btn');
    btn.disabled = false;
    if (isPlaying) {
        btn.textContent = playbackMode === 'mp3' ? 'Stop Listening (MP3)' : 'Stop Listening';
    } else {
        btn.textContent = 'Start Listening';
    }
    btn.classList.toggle('playing', isPlaying);
}

// Compose the "album" line shown under the track on lock screens and in
// notification shades: who is on, what the show is, the daypart, and the year we
// are pretending it is. Live radio has no album, so the field is free for the
// thing a listener actually wants to know - which is where in the fiction they
// have landed.
//
// Kept SHORT on purpose. Lock screens truncate hard, so when the line does not
// fit this sheds the show name first (the most expendable field when a DJ is
// also named) and only trims from the end as a last resort. Real DJ names are
// short enough that the realistic payloads never reach that fallback:
//   "Reg Blank's Show - Afternoon Drive - 1996"   41 chars, fits
//   "Cosmic Mimi - Alternative Radio - ..."       51 -> 31 by dropping the show
function stationIdentity(data) {
    const parts = [];

    // dj_name is frequently already inside show_name ("Reg Blank" /
    // "Reg Blank's Show"), and printing both reads as a stutter. Prefer the show
    // when it already names the DJ, and fall back to the DJ when the show name
    // is generic ("Alternative Radio").
    const dj = (data.dj_name || '').trim();
    const show = (data.show_name || '').trim();
    if (show && dj && show.toLowerCase().includes(dj.toLowerCase())) {
        parts.push(show);
    } else if (show && dj) {
        parts.push(`${dj} - ${show}`);
    } else if (show || dj) {
        parts.push(show || dj);
    }

    if (data.time_slot) {
        parts.push(humanizeTimeSlot(data.time_slot));
    }

    // The fiction year, not the real one. fictional_date_iso is authoritative;
    // fictional_date is a display string whose format could change.
    const iso = data.fictional_date_iso || '';
    const year = iso.slice(0, 4);
    if (/^\d{4}$/.test(year)) {
        parts.push(year);
    }

    const joined = parts.join(' \u00b7 ');
    if (joined.length <= ALBUM_MAX_CHARS) {
        return joined || 'Aether FM';
    }

    // Too long for a lock screen. Drop the SHOW first: when both a DJ and a show
    // are present the show is the more expendable half, and the daypart and year
    // are what actually locate a listener in the fiction. Only then fall back to
    // trimming from the end.
    if (dj && show && !show.toLowerCase().includes(dj.toLowerCase())) {
        const withoutShow = [dj, ...parts.slice(1)].join(' \u00b7 ');
        if (withoutShow.length <= ALBUM_MAX_CHARS) {
            return withoutShow;
        }
    }
    return joined.slice(0, ALBUM_MAX_CHARS - 1).trimEnd() + '\u2026';
}

// Lock screens and notification shades truncate hard, and where they cut is not
// ours to choose. Composing to fit means the listener loses the least useful
// field rather than a random mid-word slice.
const ALBUM_MAX_CHARS = 44;

// "afternoon_drive" -> "Afternoon Drive". The API sends the slug; only the
// display layer should know about capitalisation.
function humanizeTimeSlot(slot) {
    return String(slot)
        .split(/[_\s-]+/)
        .filter(Boolean)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');
}

// Publish the current track to the OS media controls: phone lock screen,
// notification shade, smartwatch, car head unit.
//
// WHY THIS EXISTS SEPARATELY from the #track-info element above. That element is
// the page's own display and has always worked. On a phone the listener is
// usually NOT looking at the page - they are looking at the lock screen or the
// notification shade, and those show nothing unless navigator.mediaSession is
// set explicitly. A browser will not derive them from the audio stream, not even
// when the stream carries ICY metadata (ours does: StreamTitle is present on the
// MP3 mount). That is why the song appeared on desktop and not on mobile.
//
// Works across all three playback modes (hls-session, hls-bed, mp3) because it
// is driven by the station-info poll, not by the audio engine.
function updateMediaSession(data) {
    if (!('mediaSession' in navigator)) {
        return;                       // Safari < 15, older Firefox: harmless no-op
    }

    // Prefer the structured fields. Splitting current_song on " - " in the
    // browser would mangle any title containing a dash, so the API does the
    // split and sends null when it cannot be done safely.
    let artist = 'Aether FM';
    let title = data.current_song || '1990s Alternative Radio';
    if (data.current_track && data.current_track.title) {
        artist = data.current_track.artist;
        title = data.current_track.title;
    }
    // Owner 12-28: what the listener hears at the playhead wins over the server's on-air item.
    const heard = playheadLabel();
    if (heard) {
        artist = 'Aether FM';
        title = heard;
    }

    const album = stationIdentity(data);

    try {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: title,
            artist: artist,
            album: album
            // No artwork: the site currently ships no station image, and naming
            // files that do not exist would 404 on every 30s poll while showing
            // nothing. Add an `artwork` array here once a station logo exists -
            // 192x192 and 512x512 PNGs are what platforms ask for.
        });
    } catch (e) {
        console.warn('MediaSession metadata rejected:', e);
    }
}

// Wire the OS transport controls to the player. Without these the lock-screen
// play/pause button does nothing on some platforms even when metadata shows.
// This is idempotent and safe to call more than once.
function initMediaSessionControls() {
    if (!('mediaSession' in navigator)) {
        return;
    }
    try {
        navigator.mediaSession.setActionHandler('play', () => { if (!isPlaying) togglePlayback(); });
        navigator.mediaSession.setActionHandler('pause', () => { if (isPlaying) togglePlayback(); });
        // Live radio: seeking and track-skipping are meaningless, and leaving
        // them unhandled makes the OS render dead buttons.
        for (const action of ['seekbackward', 'seekforward', 'previoustrack', 'nexttrack', 'seekto']) {
            try { navigator.mediaSession.setActionHandler(action, null); } catch (e) { /* unsupported action */ }
        }
    } catch (e) {
        console.warn('MediaSession action handlers unavailable:', e);
    }
}

// playheadLabel: the timeline item at the playhead's PDT, or null (no PDT yet, or nothing logged there).
function playheadLabel() {
    return AetherLiveSync.nowPlayingAt(timelineItems, AetherLiveSync.playheadMs(hls, audioPlayer));
}

let lastStationInfo = null;
let lastHeard = null;

// refreshNowPlaying: re-label the caption and the OS media controls when the playhead crosses into a new item.
function refreshNowPlaying() {
    const heard = playheadLabel();
    if (!heard || heard === lastHeard || !lastStationInfo) {
        return;
    }
    lastHeard = heard;
    const trackEl = document.getElementById('track-info');
    if (trackEl) {
        trackEl.textContent = heard;
    }
    updateMediaSession(lastStationInfo);
}
setInterval(refreshNowPlaying, 1000);

async function fetchNowPlaying() {
    try {
        const response = await fetch(`${API_BASE}/station-info`);
        if (!response.ok) {
            throw new Error('Failed to fetch station info');
        }

        const data = await response.json();
        console.log('Station info:', data);
        lastStationInfo = data;

        // Update fictional date
        const dateEl = document.getElementById('fictional-date');
        if (dateEl && data.fictional_date) {
            dateEl.textContent = data.fictional_date;
        }

        // Update DJ name
        const djEl = document.getElementById('dj-name');
        if (djEl && data.dj_name) {
            djEl.textContent = data.dj_name;
        }

        // Update show name
        const showEl = document.getElementById('show-name');
        if (showEl && data.show_name) {
            showEl.textContent = data.show_name;
        }

        // Update time slot
        const timeSlotEl = document.getElementById('time-slot');
        if (timeSlotEl && data.time_slot) {
            timeSlotEl.textContent = `(${data.time_slot})`;
        }

        // Update now playing track. The API currently sends a flat
        // "current_song" string ("Artist - Title"); current_track is the
        // structured shape a future API version may send.
        const trackEl = document.getElementById('track-info');
        if (trackEl) {
            if (playheadLabel()) {
                trackEl.textContent = playheadLabel();
            } else if (data.current_track && data.current_track.title) {
                const track = data.current_track;
                trackEl.textContent = `${track.artist} - ${track.title}`;
            } else if (data.current_song) {
                trackEl.textContent = data.current_song;
            } else {
                trackEl.textContent = 'Aether FM - 1990s Alternative Radio';
            }
        }

        updateMediaSession(data);
    } catch (error) {
        console.error('Error fetching station info:', error);
        const trackEl = document.getElementById('track-info');
        if (trackEl) {
            trackEl.textContent = 'Unable to load station info';
        }
    }
}

// =============================================================================
// Stream timeline (aether-fm-dt0y)
// =============================================================================
//
// The last 15 minutes of the stream as NLE-style lanes (music, DJ, ads/imaging,
// drop-in scenes). Items come from GET /timeline/recent, with the session cookie
// so a logged-in listener also sees the scenes their own stream spliced. The
// play-head sits at "now minus this listener's latency": the audio a listener
// hears is behind the live edge by hls.js's buffer, so the timeline follows the
// listener's ear, not the server's clock. Widget: js/stream-timeline.js.

const TIMELINE_URL = `${API_BASE}/timeline/recent?minutes=15`;
const TIMELINE_POLL_MS = 30000;
let streamTimeline = null;

function listenerLatencyMs() {
    // Owner 12-28: the timeline follows the playhead's PDT (now - PDT), not the newest segment.
    const ph = isPlaying ? AetherLiveSync.playheadMs(hls, audioPlayer) : null;
    if (ph !== null) {
        return Math.max(0, Date.now() - ph);
    }
    // No PDT yet: hls.js's distance from the live edge, in seconds.
    if (isPlaying && hls && typeof hls.latency === 'number' && isFinite(hls.latency)) {
        return Math.max(0, hls.latency * 1000);
    }
    return 0;
}

function initStreamTimeline() {
    const host = document.getElementById('stream-timeline');
    if (!host || typeof StreamTimeline === 'undefined') {
        return;                       // widget script missing: keep the caption only
    }
    try {
        streamTimeline = StreamTimeline.create(host, {
            ariaLabel: 'Stream timeline, last 15 minutes',
            durationMs: 15 * 60 * 1000,
            live: true,
            latencyMs: listenerLatencyMs,
            theme: 'dark',
            timeZone: 'America/Los_Angeles',
            emptyText: 'Loading the last 15 minutes...'
        });
    } catch (e) {
        console.warn('Stream timeline unavailable:', e);
        return;
    }
    // The widget's own "Now:" line (an aria-live region, following the
    // listener's latency) replaces the old caption. #track-info is kept in the
    // DOM, hidden, as the fallback if the widget ever fails to load.
    const caption = document.getElementById('track-info');
    if (caption) {
        caption.hidden = true;
    }
    // The "why this played" card (aether-fm-hmt6.5): click an aired song; logged-in listeners can flag it.
    if (typeof WhyCard !== 'undefined') {
        WhyCard.attach(host, { apiBase: API_BASE, isLoggedIn: () => isAuthenticated, ratingsOn: () => timelineRatings });
    }
    fetchTimeline();
    setInterval(fetchTimeline, TIMELINE_POLL_MS);
}

let timelineRatings = false;
let timelineItems = []; // aether-fm-uq5v: aired items for the break-only catch-up

// liveSkipTick (aether-fm-uq5v, owner 12-28): catch the player up only in an ad break, never under music,
// DJ talk or a scene; past the 54 s ceiling it seeks anyway. js/live-sync.js decideSkip makes the call.
function liveSkipTick() {
    if (!hls || !hls.playingDate || audioPlayer.paused || !Number.isFinite(hls.liveSyncPosition)) {
        return;
    }
    const ph = hls.playingDate.getTime();
    const d = AetherLiveSync.decideSkip(ph, hls.latency * 1000, ph + (hls.liveSyncPosition - audioPlayer.currentTime) * 1000, timelineItems);
    if (!d) {
        return;
    }
    const jumpS = (d.targetMs - ph) / 1000;
    if (jumpS <= 0) {
        return;
    }
    console.log(`HLS: catch-up skip ${jumpS.toFixed(1)} s (${d.reason})`);
    audioPlayer.currentTime += jumpS;
    if (window.AetherQuality) {
        AetherQuality.liveSkip(d.reason);
    }
}
setInterval(liveSkipTick, AetherLiveSync.SKIP.checkMs);

async function fetchTimeline() {
    if (!streamTimeline) {
        return;
    }
    try {
        const response = await fetch(TIMELINE_URL, { credentials: 'include' });
        if (!response.ok) {
            throw new Error(`timeline HTTP ${response.status}`);
        }
        const data = await response.json();
        timelineItems = data.items || [];
        streamTimeline.setItems(data.items || []);
        timelineRatings = data.ratings === true; // aether-fm-hmt6.9: absent while the API has ratings off
        if (typeof WhyCard !== 'undefined') {
            WhyCard.decorate(document.getElementById('stream-timeline'), timelineRatings);
        }
        streamTimeline.setStatus(data.items && data.items.length ? '' : 'Nothing logged for the last 15 minutes.');
    } catch (error) {
        console.error('Error fetching stream timeline:', error);
        streamTimeline.setStatus('Timeline unavailable right now.');
    }
}

function loginWithGitHub() {
    // Redirect to GitHub OAuth flow
    window.location.href = `${API_BASE}/auth/login/github`;
}

async function checkAuthStatus() {
    // Auth is carried by an httpOnly session cookie (BFF pattern); JavaScript
    // never sees the credential. We just ask the API who we are, sending the
    // cookie via credentials: 'include'.
    try {
        const response = await fetch(`${API_BASE}/auth/me`, {
            credentials: 'include'
        });

        if (response.ok) {
            const user = await response.json();
            isAuthenticated = true;
            updateAuthUI(true, user);
            attachRequestLine();
        } else {
            isAuthenticated = false;
            updateAuthUI(false);
        }
    } catch (error) {
        console.error('Auth check error:', error);
        isAuthenticated = false;
        updateAuthUI(false);
    }
}

// The request line box (aether-fm-tlm0.4), once per page: it stays hidden unless the API answers its consent call.
let requestLineAttached = false;
function attachRequestLine() {
    const host = document.getElementById('request-line');
    if (requestLineAttached || !host || typeof RequestLine === 'undefined') {
        return;
    }
    requestLineAttached = true;
    RequestLine.attach(host, { apiBase: API_BASE });
}

function updateAuthUI(loggedIn, user = null) {
    const loginBtn = document.getElementById('login-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const profileBtn = document.getElementById('profile-btn');
    const authInfo = document.getElementById('auth-info');

    if (loggedIn && user) {
        // Hide login button, show logout and profile
        loginBtn.style.display = 'none';
        logoutBtn.style.display = 'inline-block';
        profileBtn.style.display = 'inline-block';

        // Update info text
        const username = user.username || user.email.split('@')[0];
        authInfo.textContent = `Welcome back, ${username}! You're listening with personalized story progression.`;
    } else {
        // Show login button, hide logout and profile
        loginBtn.style.display = 'inline-block';
        logoutBtn.style.display = 'none';
        profileBtn.style.display = 'none';

        // Reset info text
        authInfo.textContent = 'Sign in to unlock your personal story progression and track what you\'ve heard.';
    }
}

function logout() {
    console.log('Logging out');

    // Revoke the server-side session first (the cookie is sent automatically),
    // then reset the UI and reload. The server clears the cookie in its response.
    fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'include'
    })
        .catch(err => console.error('Logout API error:', err))
        .finally(() => {
            updateAuthUI(false);
            window.location.reload();
        });
}

function goToProfile() {
    window.location.href = '/profile.html';
}

// After the OAuth callback the API has already set the httpOnly session cookie
// and redirected here with a clean URL, so there is no token to read from the
// query string. If a legacy ?token= is present (old links/bookmarks), strip it
// from the URL without storing it - tokens must never live in the URL or in
// localStorage (R3 / aether-fm-zgg4).
function stripLegacyTokenParam() {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('token')) {
        window.history.replaceState({}, document.title, window.location.pathname);
    }
}

stripLegacyTokenParam();
