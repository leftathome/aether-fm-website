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

// Audio player
let audioPlayer = null;
let hls = null;               // hls.js instance when the MSE path is active
let isPlaying = false;
let isAuthenticated = false;  // set by checkAuthStatus before playback starts
let playbackMode = 'hls';     // 'hls' | 'mp3'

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
});

function manifestUrl() {
    return isAuthenticated ? HLS_SESSION_URL : HLS_BED_URL;
}

function initializePlayer() {
    audioPlayer = new Audio();
    audioPlayer.preload = 'none';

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
    audioPlayer.addEventListener('error', function() {
        console.error('Audio element error:', {
            mode: playbackMode,
            code: audioPlayer.error?.code,
            message: audioPlayer.error?.message
        });
    });
}

// startPlayback wires the right engine for the current auth state and plays.
function startPlayback() {
    const url = manifestUrl();
    if (window.Hls && Hls.isSupported()) {
        startHlsJs(url);
    } else if (audioPlayer.canPlayType('application/vnd.apple.mpegurl')) {
        console.log('HLS: native playback', url);
        playbackMode = 'hls';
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
    hls = new Hls({
        // Credentials ONLY for the api host (spec section 3a): the public bed
        // host answers with Access-Control-Allow-Origin:* and browsers reject
        // credentialed fetches there.
        xhrSetup: (xhr, requestUrl) => {
            xhr.withCredentials = requestUrl.startsWith(API_BASE);
        },
    });
    hls.on(Hls.Events.ERROR, onHlsError);
    hls.on(Hls.Events.MANIFEST_PARSED, () => playCurrent());
    if (window.AetherBeacon && isAuthenticated) {
        AetherBeacon.attach(hls, Hls);
    }
    hls.loadSource(url);
    hls.attachMedia(audioPlayer);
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

// onHlsError implements the recovery ladder (spec section 5): non-fatal errors
// retry inside hls.js; a fatal playlist failure while authenticated downgrades
// to the anonymous bed (expired session); anything else fatal falls to MP3.
function onHlsError(_evt, data) {
    if (!data.fatal) return;
    console.warn('HLS fatal error:', data.type, data.details);
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        if (isAuthenticated && isPlaylistLoadFailure(data.details)) {
            console.warn('Session playlist failed; downgrading to anonymous bed');
            isAuthenticated = false;
            startHlsJs(HLS_BED_URL);
            return;
        }
        fallbackToMp3(data.details);
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        console.warn('Attempting hls.js media recovery');
        hls.recoverMediaError();
    } else {
        fallbackToMp3(data.details);
    }
}

// fallbackToMp3 is the last resort: the legacy Icecast mount, the same player
// behaviour the site had before HLS. Surfaced in the console and button text.
function fallbackToMp3(reason) {
    console.warn(`Falling back to MP3 stream (${reason})`);
    stopEngine();
    playbackMode = 'mp3';
    audioPlayer.src = STREAM_URL;
    playCurrent();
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
function stopEngine() {
    if (hls) {
        hls.destroy();
        hls = null;
    }
    audioPlayer.removeAttribute('src');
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

async function fetchNowPlaying() {
    try {
        const response = await fetch(`${API_BASE}/station-info`);
        if (!response.ok) {
            throw new Error('Failed to fetch station info');
        }

        const data = await response.json();
        console.log('Station info:', data);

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
            if (data.current_track && data.current_track.title) {
                const track = data.current_track;
                trackEl.textContent = `${track.artist} - ${track.title}`;
            } else if (data.current_song) {
                trackEl.textContent = data.current_song;
            } else {
                trackEl.textContent = 'Aether FM - 1990s Alternative Radio';
            }
        }
    } catch (error) {
        console.error('Error fetching station info:', error);
        const trackEl = document.getElementById('track-info');
        if (trackEl) {
            trackEl.textContent = 'Unable to load station info';
        }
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

function updateAuthUI(isAuthenticated, user = null) {
    const loginBtn = document.getElementById('login-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const profileBtn = document.getElementById('profile-btn');
    const authInfo = document.getElementById('auth-info');

    if (isAuthenticated && user) {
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
