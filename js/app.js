// Aether FM - Client-side JavaScript

const API_BASE = 'https://api.radioaether.org';
const STREAM_URL = 'https://stream.radioaether.org/aether.mp3';

// Audio player
let audioPlayer = null;
let isPlaying = false;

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

function initializePlayer() {
    console.log('Initializing audio player with URL:', STREAM_URL);
    audioPlayer = new Audio(STREAM_URL);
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

    audioPlayer.addEventListener('error', function(e) {
        console.error('Audio error:', e);
        console.error('Error details:', {
            code: audioPlayer.error?.code,
            message: audioPlayer.error?.message
        });
        const errorMessages = {
            1: 'Stream loading aborted',
            2: 'Network error while loading stream',
            3: 'Stream decoding failed',
            4: 'Stream format not supported'
        };
        const msg = errorMessages[audioPlayer.error?.code] || 'Unknown error';
        alert(`Unable to play stream: ${msg}`);
    });
}

function togglePlayback() {
    console.log('Toggle playback clicked. Current state:', isPlaying ? 'playing' : 'stopped');

    if (!audioPlayer) {
        console.error('Audio player not initialized');
        return;
    }

    if (isPlaying) {
        console.log('Pausing playback');
        audioPlayer.pause();
    } else {
        console.log('Starting playback');
        const btn = document.getElementById('listen-btn');
        btn.disabled = true;
        btn.textContent = 'Connecting...';

        audioPlayer.play().catch(err => {
            console.error('Playback error:', err);
            btn.disabled = false;
            btn.textContent = 'Start Listening';
            alert(`Unable to start playback: ${err.message}\n\nTry clicking the button again.`);
        });
    }
}

function updatePlayButton() {
    const btn = document.getElementById('listen-btn');
    btn.disabled = false;
    btn.textContent = isPlaying ? 'Stop Listening' : 'Start Listening';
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
            updateAuthUI(true, user);
        } else {
            updateAuthUI(false);
        }
    } catch (error) {
        console.error('Auth check error:', error);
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
