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

    // Update now playing every 30 seconds
    setInterval(fetchNowPlaying, 30000);
});

function initializePlayer() {
    audioPlayer = new Audio(STREAM_URL);
    audioPlayer.preload = 'none';

    audioPlayer.addEventListener('playing', function() {
        isPlaying = true;
        updatePlayButton();
    });

    audioPlayer.addEventListener('pause', function() {
        isPlaying = false;
        updatePlayButton();
    });

    audioPlayer.addEventListener('error', function(e) {
        console.error('Audio error:', e);
        alert('Unable to connect to stream. Please try again later.');
    });
}

function togglePlayback() {
    if (!audioPlayer) return;

    if (isPlaying) {
        audioPlayer.pause();
    } else {
        audioPlayer.play().catch(err => {
            console.error('Playback error:', err);
            alert('Unable to start playback. Please check your browser settings.');
        });
    }
}

function updatePlayButton() {
    const btn = document.getElementById('listen-btn');
    btn.textContent = isPlaying ? 'Stop Listening' : 'Start Listening';
    btn.classList.toggle('playing', isPlaying);
}

async function fetchNowPlaying() {
    try {
        const response = await fetch(`${API_BASE}/station-info`);
        if (!response.ok) {
            throw new Error('Failed to fetch now playing');
        }

        const data = await response.json();
        const nowPlayingEl = document.querySelector('.now-playing');

        if (data.current_track && data.current_track.title) {
            const track = data.current_track;
            nowPlayingEl.textContent = `Now Playing: ${track.artist} - ${track.title}`;
        } else {
            nowPlayingEl.textContent = 'Now Playing: Aether FM';
        }
    } catch (error) {
        console.error('Error fetching now playing:', error);
        document.querySelector('.now-playing').textContent = 'Now Playing: Aether FM';
    }
}

function loginWithGitHub() {
    // Redirect to GitHub OAuth flow
    window.location.href = `${API_BASE}/auth/login/github`;
}

async function checkAuthStatus() {
    const token = localStorage.getItem('aether_token');
    if (!token) {
        updateAuthUI(false);
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/auth/me`, {
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        if (response.ok) {
            const user = await response.json();
            updateAuthUI(true, user);
        } else {
            // Token invalid, clear it
            localStorage.removeItem('aether_token');
            updateAuthUI(false);
        }
    } catch (error) {
        console.error('Auth check error:', error);
        updateAuthUI(false);
    }
}

function updateAuthUI(isAuthenticated, user = null) {
    const loginBtn = document.getElementById('login-btn');

    if (isAuthenticated && user) {
        loginBtn.textContent = `Welcome, ${user.username || user.email}`;
        loginBtn.disabled = true;
        loginBtn.style.cursor = 'default';
    } else {
        loginBtn.textContent = 'Sign In with GitHub';
        loginBtn.disabled = false;
        loginBtn.style.cursor = 'pointer';
    }
}

// Handle OAuth callback (check URL params for token)
function handleOAuthCallback() {
    const urlParams = new URLSearchParams(window.location.search);
    const token = urlParams.get('token');

    if (token) {
        localStorage.setItem('aether_token', token);
        // Remove token from URL
        window.history.replaceState({}, document.title, window.location.pathname);
        checkAuthStatus();
    }
}

handleOAuthCallback();
