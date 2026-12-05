# Aether FM - Website

Main landing page for Aether FM, a 1990s alternative radio station with personalized story progression.

## Overview

This repository contains the static website served at `radioaether.org` and `www.radioaether.org`.

**Live Site:** https://radioaether.org (GitHub Pages)

## Architecture

- **Static site** - Pure HTML/CSS/JS (no build process required)
- **Hosted on GitHub Pages** - Automatic deployment on push to main
- **CDN-backed** - Fast global delivery via GitHub's CDN
- **OAuth integration** - Links to backend API for authentication

## Directory Structure

```
aether-fm-website/
├── index.html          # Main landing page
├── css/
│   └── style.css      # Styles
├── js/
│   └── app.js         # Client-side functionality
└── README.md          # This file
```

## Backend Integration

The website connects to:
- **API**: `https://api.radioaether.org` - Authentication, user data
- **Stream**: `https://stream.radioaether.org/aether.mp3` - Audio stream

## Local Development

Just open `index.html` in a browser. No build step required.

For local testing with CORS:
```bash
# Python 3
python -m http.server 8080

# Then visit: http://localhost:8080
```

## Stream timeline widget

`js/stream-timeline.js` + `css/stream-timeline.css` draw the last 15 minutes of the
stream as NLE-style lanes (music, DJ, ads/imaging, drop-in scenes) in place of the old
Now Playing line, fed by `GET https://api.radioaether.org/timeline/recent`. This repo is
the single source of truth for the widget; aether-ops-dashboard vendors a pinned copy.
Design and data-source notes: `docs/2026-12-05-stream-timeline-design.md`.

```bash
node --test tests/*.test.js          # layout math, wrapping, overlap lanes (no deps)
# fixture screenshots (desktop + phone), in the Playwright container:
podman run --rm -v "$PWD":/site:Z -v /tmp/shots:/out:Z -w /site \
    mcr.microsoft.com/playwright/python:v1.49.1-noble \
    sh -c 'pip install -q playwright==1.49.1 && python tests/visual/screenshot_site.py /out'
```

## Deployment

1. Push to `main` branch
2. GitHub Pages automatically deploys
3. Site is live at `radioaether.org`

## DNS Configuration

Point your domain to GitHub Pages:

**For apex domain (radioaether.org):**
```
A     @     185.199.108.153
A     @     185.199.109.153
A     @     185.199.110.153
A     @     185.199.111.153
```

**For www subdomain:**
```
CNAME www   yourusername.github.io
```

## Features

- Stream player (HTML5 audio)
- OAuth authentication (GitHub)
- Now playing display (fetches from API)
- Responsive design
- 90s-inspired aesthetic

## License

© 2026 Aether FM. All rights reserved.

## Player Smoke Matrix (aether-fm-j4ds)

The player is HLS-first: hls.js (vendored 1.5.13) on MSE browsers, native HLS on
Safari/iOS, Icecast MP3 as last resort. Anonymous listeners play the public
shared bed (`stream.radioaether.org/segments/bed.m3u8`); authenticated listeners
play `api.radioaether.org/session/me/playlist.m3u8` with the session cookie.

Run after any player change (spec: docs/superpowers/specs/2026-07-04-hls-website-player-design.md
in the parent aether-fm repo):

| Check | How | Last run |
|-------|-----|----------|
| Anonymous HLS plays (Chrome/Firefox) | Start Listening while logged out; console shows `HLS: hls.js playback .../segments/bed.m3u8`; segments load; no MP3 fallback | 2026-07-05 PASS (headless Chrome vs production: bed manifest + 5 segments, playing state, no fallback, no errors) |
| Authenticated HLS plays | Log in, Start Listening; manifest URL is `/session/me/playlist.m3u8`; bed segments load from stream host, cross-origin | 2026-07-05 pending (needs a real login; verify post-deploy) |
| Safari native HLS | Start Listening in Safari; no hls.js logs; audio plays via native `audio.src` | 2026-07-05 pending (no Safari in test env) |
| Icecast restart resilience | `kubectl delete pod -n aether-fm -l app.kubernetes.io/component=icecast` mid-playback; HLS playback unaffected | 2026-07-05 PASS (verified listening: pod killed mid-playback, segments kept flowing, no fallback, no fatal errors) |
| Session expiry downgrade | Expire/delete the session mid-playback; player downgrades to anonymous bed, not MP3 | pending |
| MP3 fallback | Block `stream.radioaether.org/segments/` (devtools request blocking); button shows `Stop Listening (MP3)` | pending |
| UI contract | Now-playing/DJ/date populate; login/logout/profile work unchanged | 2026-07-05 PASS (station-info path untouched; verified live) |
