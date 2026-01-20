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
