// Aether FM - Profile Page JavaScript

const API_BASE = 'https://api.radioaether.org';

// Initialize on page load
document.addEventListener('DOMContentLoaded', function() {
    checkAuth();
    setupEventListeners();
});

function setupEventListeners() {
    document.getElementById('back-btn').addEventListener('click', () => {
        window.location.href = '/';
    });

    document.getElementById('logout-btn').addEventListener('click', logout);
    document.getElementById('forget-me-btn').addEventListener('click', showForgetMeModal);
    document.getElementById('confirm-forget-btn').addEventListener('click', confirmForgetMe);
    document.getElementById('cancel-forget-btn').addEventListener('click', hideForgetMeModal);
}

async function checkAuth() {
    const token = localStorage.getItem('aether_token');

    if (!token) {
        // Not logged in, redirect to home
        window.location.href = '/?message=login_required';
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/auth/me`, {
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        if (!response.ok) {
            throw new Error('Authentication failed');
        }

        const user = await response.json();
        console.log('User data:', user);
        displayUserInfo(user);
    } catch (error) {
        console.error('Auth check error:', error);
        localStorage.removeItem('aether_token');
        window.location.href = '/?message=session_expired';
    }
}

function displayUserInfo(user) {
    // Avatar
    const avatarEl = document.getElementById('avatar');
    if (user.avatar_url) {
        avatarEl.src = user.avatar_url;
    } else {
        avatarEl.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(user.username || user.email)}&size=128&background=e91e63&color=fff`;
    }

    // Display name
    document.getElementById('display-name').textContent = user.display_name || user.username || 'Aether Listener';

    // Email
    document.getElementById('email').textContent = user.email || '';

    // Provider (if available from user object)
    const providerEl = document.getElementById('provider');
    if (user.provider) {
        providerEl.textContent = `Connected via ${user.provider}`;
    } else {
        providerEl.textContent = 'Connected via OAuth';
    }

    // Member since (if available)
    if (user.created_at) {
        const date = new Date(user.created_at);
        document.getElementById('member-since').textContent = date.toLocaleDateString();
    }

    // Last login (if available)
    if (user.last_login_at) {
        const date = new Date(user.last_login_at);
        document.getElementById('last-login').textContent = date.toLocaleDateString();
    }
}

function logout() {
    console.log('Logging out');

    const token = localStorage.getItem('aether_token');

    // Clear token
    localStorage.removeItem('aether_token');

    // Call logout endpoint
    if (token) {
        fetch(`${API_BASE}/auth/logout`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`
            }
        }).catch(err => console.error('Logout API error:', err));
    }

    // Redirect to home
    window.location.href = '/?message=logged_out';
}

function showForgetMeModal() {
    document.getElementById('forget-me-modal').style.display = 'flex';
}

function hideForgetMeModal() {
    document.getElementById('forget-me-modal').style.display = 'none';
}

async function confirmForgetMe() {
    const token = localStorage.getItem('aether_token');

    if (!token) {
        window.location.href = '/';
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/auth/forget-me`, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        if (!response.ok) {
            throw new Error('Failed to delete account');
        }

        // Clear token
        localStorage.removeItem('aether_token');

        // Redirect to home with success message
        window.location.href = '/?message=account_deleted';
    } catch (error) {
        console.error('Error deleting account:', error);
        alert('Failed to delete account. Please try again or contact support.');
        hideForgetMeModal();
    }
}
