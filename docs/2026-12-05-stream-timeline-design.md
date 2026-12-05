# Stream Timeline -- Design

Bead: `aether-fm-dt0y`. Date: 2026-12-05. Status: design approved for build; data
source decisions open (see "Open decisions").

## 1. What the owner asked for

A Final Cut / Premiere style **linear timeline** of the last 15 minutes of what the
stream actually played for the current listener, replacing the "Now Playing" line on
radioaether.org. Lanes (horizontal strips on one shared time axis):

| Lane | What goes on it |
|------|-----------------|
| Music | songs, as clips (`Artist - Title`) |
| DJ | DJ voice: talk breaks, song intros/back-announces, news / weather / traffic / time checks; may overlap a song's intro or outro |
| Ads / imaging | spots, PSAs, promos, station IDs, sweepers |
| Drop-in scenes | personalised story scenes spliced into the listener's stream |

The **same widget** is reused in the admin site (aether-ops-dashboard,
`aether-admin.orac.local`):

* **Recently played** -- a live 15-minute window in a frame.
* **Hourly schedule** -- one hour as four 15-minute rows. Clips that cross a row
  boundary wrap: they end at the right edge of one row with a continuation cue and
  resume at the left edge of the next. A play-head marks the current time.
* **Live view** -- the play-head advances in real time and the window scrolls.

## 2. Where things live (verified 2026-12-05)

| Concern | Repo / GitLab project | Deployed by |
|---------|----------------------|-------------|
| Public site + player | `aether-fm-website` / `aether-fm/streaming/website` | GitHub Pages (push to main of the GitHub mirror), **not** gitops |
| Admin site | `aether-ops-dashboard` / `aether-fm/ops/ops-dashboard` (FastAPI + Jinja + Tailwind CDN + Alpine) | gitops `clusters/orac/apps/aether-fm/deployment-aether-ops-dashboard.yaml` (plain manifests, image pinned by commit sha), behind authentik |
| Public API (`api.radioaether.org`) | `aether-streaming-service` / `services/stream-coordinator` (FastAPI, has the `aether_events` pool) | aether-fm HelmRelease (chart `streaming-service`) |
| Per-session HLS | `aether-streaming-service` / `services/manifest` (Go) | same HelmRelease |
| Schedules, exports, DJ lines | `aether-content-generator` (schedule-builder, playlist-export-worker / hourly_export, banter_injection, scene-writer) | same HelmRelease |
| Shared schema | `shared` (`aether-fm/platform/shared`, alembic) | migrations job |

## 3. Data-source findings: actual vs planned

Queried read-only on the CNPG replica (`postgres-2`; primary is `postgres-1`).

### 3.1 What is recorded as **actually played** -- almost nothing

| Source | State | Usable for "actual"? |
|--------|-------|---------------------|
| `station_play_log` | **0 rows.** The 15 s Icecast poller (`aether-streaming-service-eb8`) sits unmerged on `feat/eb8-play-log-poller`; deployed coordinator is v1.4.1 | Not today. When it lands it gives song-level start times at 15 s resolution, no item type, no DJ/ad lane |
| `playback_events` | 413 rows, **all scene telemetry from the 2026-07-19 first-scene slice** (`scene_started` / `scene_completed` / `insert_skipped`, `source=segment_telemetry` or `client_beacon`) | Yes, for the drop-in-scene lane, per listener. Timestamps are segment-fetch times, so they lead real audio by the player's buffer (~6-30 s) |
| `listening_intervals`, `listening_sessions`, `ad_playback_log`, `scene_playback_log` | 0 rows | No |
| `hour_plans` / `hour_plan_items` / `hour_plan_events` (`phase='playout'`) | 0 rows (hot-clock solver not running) | Not today; this is the schema the timeline item shape is designed to map onto 1:1 |
| Liquidsoap stdout `Now playing: Artist - Title (file)` + `Transition: a -> b, type=...` | Present, in pod logs (and Loki) | Proves what aired, but logs are not an API and wall-clock-sync skips also log "Now playing" for every skipped element |
| Icecast `status-json.xsl` | current title only | Now only, no history |

**Per-listener actual playback is not recorded.** The bed (music, DJ, ads, imaging) is
one shared Liquidsoap output; a listener hears it shifted by their HLS latency. Only
spliced scenes are per listener, and only those are logged.

### 3.2 What is **planned**

* `daily_schedules` (keyed by `air_date`, America/Los_Angeles) + `schedule_time_slots`
  (bare `TIME` start/end in station local time, `slot_type`, `content_reference` JSON
  with `artist_name`, `track_title`, `title`, `asset_id`, `asset_table`). Present for
  every air day (e.g. 2026-12-05 = schedule_date 1995-01-25: 280 music_block, 96
  ad_break, 73 promo, 24 station_id, 25 scene_slot).
* `scene_slot` rows **overlay** their host `music_block`
  (`content_reference.overlay.replaces = "music"`): they are the drop-in lane, not a
  collision.
* The hourly export (`/playlists/<air_date>/hour_HH.m3u`, consumed by Liquidsoap) is
  **richer than the schedule**: export-time injection (`banter_injection.py`, song IDs)
  adds news, traffic, time checks, casual DJ talk and song IDs that have **no
  schedule_time_slots row**, and station IDs are re-timed (30 s slot vs a 6 s legal ID
  + 28 s news item). That file is not persisted in the DB and neither the coordinator
  nor the dashboard mounts `/playlists`. `rundown.py` already knows how to turn it into
  an overlap-corrected air order.

### 3.3 Planned is not actual -- measured drift

Hour 00, air date 2026-12-05: Liquidsoap restarted at 00:45:27 PST, wall-clock sync
computed "track 16, seek 112 s" from raw EXTINF sums and skipped through the queue.
After it settled, every element aired **~810 s (13.5 min) later than the export's
overlap-corrected offset**, and `schedule_time_slots` was off by about the same.
Planned times are therefore a good *shape* (order, durations, overlaps) but cannot be
labelled as what the listener heard. Every item the API returns carries
`source: "planned" | "actual"` and the widget renders the two differently.

### 3.4 What must be emitted to make it exact (proposed, owner decision)

1. **Station air log (bed truth).** Liquidsoap `on_track` (on the final mixed source,
   after crossfade, not the pre-cross playlist) posts
   `{element_id, kind, started_at (UTC, ms), planned_ms, file, artist, title, performers, transition}`
   to a coordinator internal route, which inserts into an air-log table -- either new
   columns on `station_play_log` (`kind`, `ended_at`, `element_id`, `source='liquidsoap'`)
   or `hour_plan_events(phase='playout')` once hot-clock planning is live. The previous
   row's `ended_at` is closed by the next start minus the written overlap. Sync skips
   must not log (only log when the element produces audio for > 1 s).
2. **Export rundown persisted.** hourly_export writes the overlap-corrected rundown
   (the `rundown.py --format json` shape) into the DB (or `hour_plan_items`) so the
   planned DJ lane exists without `/playlists` access.
3. **Per-listener offset.** The bed segments carry no `EXT-X-PROGRAM-DATE-TIME`; the
   manifest synthesises PDT for session playlists only. Either Liquidsoap emits PDT on
   `bed.m3u8`, or the player keeps doing what this design does: `playhead = now -
   hls.latency`. Scene splices keep coming from `playback_events`; the client
   completion beacon is the precise tier.

With (1) and (3) the listener timeline is exact: air log shifted by the listener's
latency, with that session's splices overlaid on the scenes lane.

## 4. Item contract: `stream-timeline/1`

```json
{
  "schema": "stream-timeline/1",
  "now": "2026-12-05T22:31:10Z",
  "tz": "America/Los_Angeles",
  "window": {"start": "2026-12-05T22:16:10Z", "end": "2026-12-05T22:31:10Z"},
  "items": [
    {"id": "slot:...", "kind": "song", "lane": "music",
     "start": "2026-12-05T22:15:45Z", "end": "2026-12-05T22:19:15Z",
     "label": "Green Day - Welcome to Paradise", "sublabel": null,
     "source": "planned", "slot_type": "music_block"}
  ],
  "sources": {"planned": "schedule_time_slots", "actual": ["playback_events"]}
}
```

* `kind`: `song | dj | news | spot | imaging | scene`.
* `lane`: `music | dj | ads | scenes` (`news`/`weather`/`traffic` go on `dj`).
* `source`: `planned` (inferred from the schedule) or `actual` (recorded).
* `start`/`end` are UTC ISO-8601; overlaps are allowed (DJ over an intro, crossfades).
* Maps 1:1 from `hour_plan_items` (`kind`, `start_ms`, `nominal_ms`) when that fills.

`slot_type` -> kind / lane:

| slot_type | kind | lane |
|-----------|------|------|
| music_block | song | music |
| talk_break, post_song, feature | dj | dj |
| news, weather | news | dj |
| ad_break, spot, psa | spot | ads |
| promo, station_id, cart, filler | imaging | ads |
| scene_slot | scene | scenes |

Labels: songs `artist_name - track_title`; spots the advertiser (`ad_assets.advertiser`)
with the spot title as sublabel; DJ items the DJ name plus a short transcript snippet
when a script is known; scenes the scene title (only for the listener who heard it).

## 5. Endpoints

| Route | Service | Auth | Returns |
|-------|---------|------|---------|
| `GET /timeline/recent?minutes=15` | stream-coordinator (`api.radioaether.org`) | optional session cookie | `[now-15m, now]`, clamped server side (no future items, so no schedule spoilers). Planned bed items; scene slots are **omitted** for anonymous listeners (the bed kept playing the host song); for a cookie session, that user's `scene_started`/`scene_completed` pairs become `actual` scene items. `station_play_log` rows, when present, replace planned music items as `actual` |
| `GET /api/timeline/recent?minutes=15` | ops-dashboard | X-API-Key (existing gate) + authentik | Station view: planned items including planned scene slots, plus actual play-log rows |
| `GET /api/timeline/hour?date=YYYY-MM-DD&hour=H` | ops-dashboard | same | The scheduled hour (planned), station local time |

The slot -> item mapping is one pure, dependency-free Python module
(`stream_timeline_items.py`), canonical in the streaming-service repo and vendored
byte-for-byte into ops-dashboard (sha256 pinned by a test). One JSON contract fixture
(`tests/fixtures/stream-timeline-contract.json`) is checked by both services' tests and
by the widget's tests.

## 6. Widget

* **One file pair, vanilla JS + CSS, no build** (both hosts are buildless: the site is
  static, the dashboard is Jinja + CDN Tailwind/Alpine): `js/stream-timeline.js`
  (classic script, IIFE, exposes `window.StreamTimeline`; also `module.exports` so
  `node --test` can run the pure layout functions) and `css/stream-timeline.css`.
* **Single source of truth:** canonical in `aether-fm-website`. ops-dashboard vendors
  a copy under `backend/static/vendor/stream-timeline/` with a `SOURCES.json`
  (source repo, commit, sha256); a pytest fails if the copy drifts from the recorded
  hash. Updating = run `scripts/sync-stream-timeline.sh <website-commit>` there.
* **API:** `StreamTimeline.create(el, opts)` -> `{setItems, setPlayhead, setWindow, destroy}`.
  Options: `windowStart`, `durationMs` (default 900 000), `items[]`, `lanes[]`
  (`{id, label}`), `playhead` (ms), `live` (bool: play-head follows `now() - latencyMs`
  and the window scrolls with it), `chunkMs` (when set, the window is cut into rows of
  this length -- the hourly view uses `durationMs=3600000, chunkMs=900000`),
  `theme` (`dark | light | auto`), `formatTime`.
* **Pure layout functions** (unit tested): `clipToRange`, `assignSubLanes`
  (greedy interval partitioning per lane, with an overlap tolerance so a 3 s crossfade
  does not open a second row but a DJ talk-over or a real overlap does),
  `chunkRanges`, `layoutChunk`, `tickMarks`, `itemAt`.
* **Rendering:** a fixed lane-label column plus a track area positioned in percent of
  the window. Clips show label + sublabel, `planned` clips are hatched/outlined,
  `actual` clips solid. Wrapped clips get a notched edge and an arrow cue
  (`continues-before` / `continues-after`). The play-head is a vertical line with a
  time tag; in chunked mode only the row containing it shows it and that row is
  highlighted.
* **Responsive:** the widget never widens the page; below ~560 px the track area keeps
  a min width and scrolls horizontally inside its own frame, auto-scrolled to keep the
  play-head in view.
* **Accessible:** the visual lanes are `aria-hidden`; an always-present ordered list
  (visually hidden, toggleable "Show as list") gives every item with local start/end
  times, lane, label and planned/played; a polite live region announces the item under
  the play-head when it changes.
* **Themes:** CSS custom properties; `data-theme="dark"` on the site (matches its
  `--dark-bg` / `--primary-color` palette), `light` in the admin (Tailwind gray),
  `auto` follows `prefers-color-scheme`. No emoji anywhere.

### Website integration

The "Now Playing" block becomes the timeline. The `/station-info` poll stays (it feeds
DJ / date / MediaSession and the one-line caption under the timeline); a new
`/timeline/recent` poll (30 s, with credentials so a logged-in listener gets their
scenes) feeds the widget; a 1 s tick advances the play-head at `Date.now() - latency`,
where latency is `hls.latency` on hls.js, otherwise 0.

### Admin integration

New page `/stream-timeline` ("Timeline" in the nav): "Recently played" (live, framed)
and "Hourly schedule" (date + hour pickers, four rows, wrap, play-head when the hour is
the current one).

## 7. Tests

* Widget: `node --test tests/` -- layout math, wrapping, overlap sub-lanes, contract
  fixture renders; wired as a CI job (`node:22-alpine`, already used by `lint:js`).
* stream-coordinator: pytest for the mapping module and `/timeline/recent` (anonymous,
  cookie, clamp, midnight-crossing window) with a stubbed pool.
* ops-dashboard: pytest for both endpoints + vendored-copy hash check.
* Playwright screenshots of the site widget (desktop + 390 px phone) and both admin
  views, served from fixtures, run in the `mcr.microsoft.com/playwright` container.

## 8. Open decisions (owner)

1. **Air log emitter** (3.4.1): approve Liquidsoap `on_track` -> coordinator -> air-log
   table (schema: extend `station_play_log` or use `hour_plan_events`). Until then the
   bed lanes are `planned`.
2. **Persist the export rundown** (3.4.2) so the planned DJ lane (news, traffic, casual
   talk, song IDs) exists; today the DJ lane is empty except where the schedule has a
   talk slot.
3. **eb8 play-log poller**: merge as an interim song-level actual, or skip straight to
   (1)?
4. **Wall-clock sync drift** (3.3): the restart seek lands ~13 min off plan; worth its
   own bead regardless of this feature.
5. **Scene visibility**: anonymous listeners see no scene lane items; a logged-in
   listener sees only scenes they were actually spliced. Admin sees all planned scene
   slots. Confirm that is the intended spoiler policy.
