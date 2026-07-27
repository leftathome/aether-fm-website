# Documentation Atlas Pointer — aether-fm-website

This repo is one component of the Aether FM multi-repo project. The **architecture atlas** —
how every stage fits together, interfaces between components, and the full cross-repo doc
inventory — lives in the parent coordination repo:

- Atlas home: `aether-fm/docs/atlas/README.md`
- Stage pages most relevant to this repo:
  - Cross-Cutting Concerns: `aether-fm/docs/atlas/10-cross-cutting.md`
  - Tracking User Progress and Serving the Site: `aether-fm/docs/atlas/09-user-site.md`
  - Rendering the Per-User Streams: `aether-fm/docs/atlas/08-per-user-streams.md`
  - Rendering the Anonymous Stream Bed: `aether-fm/docs/atlas/07-stream-bed.md`

Cross-stage questions (where data comes from / goes to, shared DB tables) should be answered
from the atlas stage pages, not by searching other repos.

## Local documents in this repo (2)

One line per doc, path relative to this repo root:

- `AGENTS.md` — guide/active: Boilerplate-ish agent process doc: use beads (bd) for issue tracking and follow the mandatory 'landing the plane' session-completion workflow (file issues, run quality gates, update issue status, always push to remote before ending a session). Dev-process guidance only, no product content.
- `README.md` — guide/active, 2026-07-05: README for the static GitHub Pages site at radioaether.org: architecture (pure HTML/CSS/JS, no build), backend integration (api.radioaether.org, stream.radioaether.org), deployment and DNS setup. Contains the Player Smoke Matrix (aether-fm-j4ds) for the HLS-first player (hls.js on MSE browsers, native HLS on Safari, Icecast MP3 fallback; anonymous bed vs authenticated per-session playlist.m3u8), with last-run results dated 2026-07-05 -- anonymous HLS and Icecast-restart resilience PASS, several checks still pending.
