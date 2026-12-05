// Aether FM - Stream Timeline widget (stream-timeline/1)
//
// A Final Cut / Premiere style linear timeline: lanes (music, DJ, ads/imaging,
// drop-in scenes) on one shared time axis, a play-head, and optional chunking of
// a long window into rows (the admin "hourly schedule": one hour as four
// 15-minute rows, with clips that cross a row boundary wrapping onto the next
// row with a continuation cue).
//
// SINGLE SOURCE OF TRUTH: this file and css/stream-timeline.css live in the
// aether-fm-website repo. aether-ops-dashboard vendors a byte-identical copy
// (backend/static/vendor/stream-timeline/, pinned by sha256 in SOURCES.json and
// checked by a test). Change it here, then run that repo's
// scripts/sync-stream-timeline.sh. Design: docs/2026-12-05-stream-timeline-design.md
//
// Classic script on purpose (no ES modules, no build): both hosts load plain
// <script> tags and CI checks it with `node --check`. Browser: window.StreamTimeline.
// Node (tests): module.exports. The pure layout functions have no DOM access.
//
// Data contract (one item):
//   { id, kind: song|dj|news|spot|imaging|scene, lane: music|dj|ads|scenes,
//     start, end (ISO string, Date or epoch ms), label, sublabel,
//     source: planned|actual }
//
// All text is written with textContent, never innerHTML: labels come from the
// API and ultimately from scraped metadata.

(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.StreamTimeline = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var VERSION = '1.0.0';
    var MINUTE = 60000;

    // `short` is shown instead of `label` on narrow screens (CSS swaps them).
    var DEFAULT_LANES = [
        { id: 'music', label: 'Music', short: 'Music' },
        { id: 'dj', label: 'DJ', short: 'DJ' },
        { id: 'ads', label: 'Ads / imaging', short: 'Ads' },
        { id: 'scenes', label: 'Drop-in scenes', short: 'Scenes' }
    ];

    // Which lane an item goes to when the producer did not say.
    var KIND_LANE = {
        song: 'music',
        dj: 'dj',
        news: 'dj',
        spot: 'ads',
        imaging: 'ads',
        scene: 'scenes'
    };

    var KIND_NAME = {
        song: 'Song',
        dj: 'DJ',
        news: 'News',
        spot: 'Ad',
        imaging: 'Imaging',
        scene: 'Scene'
    };

    // ---------------------------------------------------------------------
    // Pure layout functions (unit tested in tests/stream-timeline.test.js)
    // ---------------------------------------------------------------------

    function toMs(t) {
        if (t === null || t === undefined || t === '') {
            return NaN;
        }
        if (typeof t === 'number') {
            return t;
        }
        if (t instanceof Date) {
            return t.getTime();
        }
        return Date.parse(String(t));
    }

    // Validate and normalise API items. Drops items with no usable time range
    // rather than throwing: one bad row must not blank the whole timeline.
    function normalizeItems(items) {
        var out = [];
        (items || []).forEach(function (raw, i) {
            if (!raw) {
                return;
            }
            var s = toMs(raw.start);
            var e = toMs(raw.end);
            if (!isFinite(s) || !isFinite(e) || e <= s) {
                return;
            }
            var kind = raw.kind || 'song';
            out.push({
                id: raw.id !== undefined && raw.id !== null ? String(raw.id) : 'item-' + i,
                kind: kind,
                lane: raw.lane || KIND_LANE[kind] || 'music',
                startMs: s,
                endMs: e,
                label: raw.label ? String(raw.label) : (KIND_NAME[kind] || 'Item'),
                sublabel: raw.sublabel ? String(raw.sublabel) : '',
                source: raw.source === 'actual' ? 'actual' : 'planned'
            });
        });
        out.sort(function (a, b) {
            return a.startMs - b.startMs || a.endMs - b.endMs;
        });
        return out;
    }

    // Intersect one item with [rangeStart, rangeEnd). Returns null when it does
    // not show in the range. continuesBefore/After drive the wrap cue: the clip
    // started in an earlier row / carries on into the next one.
    function clipToRange(item, rangeStart, rangeEnd) {
        if (!(rangeEnd > rangeStart)) {
            return null;
        }
        if (item.endMs <= rangeStart || item.startMs >= rangeEnd) {
            return null;
        }
        var s = Math.max(item.startMs, rangeStart);
        var e = Math.min(item.endMs, rangeEnd);
        var span = rangeEnd - rangeStart;
        return {
            item: item,
            startMs: s,
            endMs: e,
            leftPct: ((s - rangeStart) / span) * 100,
            widthPct: ((e - s) / span) * 100,
            continuesBefore: item.startMs < rangeStart,
            continuesAfter: item.endMs > rangeEnd
        };
    }

    // Greedy interval partitioning: put each clip in the first sub-row whose
    // last clip has ended (allowing `toleranceMs` of overlap, so a 3 s crossfade
    // between two songs stays on one row while a DJ talk-over or a genuinely
    // simultaneous clip opens a second row, like an NLE's stacked tracks).
    // Input: clips (anything with startMs/endMs) - returned with .row set.
    function assignSubLanes(clips, toleranceMs) {
        var tol = toleranceMs > 0 ? toleranceMs : 0;
        var sorted = clips.slice().sort(function (a, b) {
            return a.startMs - b.startMs || a.endMs - b.endMs;
        });
        var rowEnds = [];
        sorted.forEach(function (c) {
            var row = -1;
            for (var r = 0; r < rowEnds.length; r++) {
                if (c.startMs >= rowEnds[r] - tol) {
                    row = r;
                    break;
                }
            }
            if (row === -1) {
                row = rowEnds.length;
                rowEnds.push(c.endMs);
            } else {
                rowEnds[row] = Math.max(rowEnds[row], c.endMs);
            }
            c.row = row;
        });
        return { clips: sorted, rows: Math.max(1, rowEnds.length) };
    }

    // Cut [start, start+duration) into consecutive rows of chunkMs. No chunkMs
    // (or a chunk at least as long as the window) means one row.
    function chunkRanges(startMs, durationMs, chunkMs) {
        if (!(durationMs > 0)) {
            return [];
        }
        if (!(chunkMs > 0) || chunkMs >= durationMs) {
            return [[startMs, startMs + durationMs]];
        }
        var out = [];
        for (var s = startMs; s < startMs + durationMs; s += chunkMs) {
            out.push([s, Math.min(s + chunkMs, startMs + durationMs)]);
        }
        return out;
    }

    // Lay out one row (chunk): per lane, the visible clips with sub-rows.
    function layoutChunk(items, lanes, rangeStart, rangeEnd, toleranceMs) {
        var laneIds = {};
        lanes.forEach(function (l) {
            laneIds[l.id] = true;
        });
        return lanes.map(function (lane) {
            var clips = [];
            items.forEach(function (it) {
                var lid = laneIds[it.lane] ? it.lane : lanes[0].id;
                if (lid !== lane.id) {
                    return;
                }
                var c = clipToRange(it, rangeStart, rangeEnd);
                if (c) {
                    clips.push(c);
                }
            });
            var packed = assignSubLanes(clips, toleranceMs);
            return { lane: lane, clips: packed.clips, rows: packed.rows };
        });
    }

    // Axis ticks at whole multiples of stepMs inside [rangeStart, rangeEnd].
    function tickMarks(rangeStart, rangeEnd, stepMs) {
        var out = [];
        if (!(stepMs > 0) || !(rangeEnd > rangeStart)) {
            return out;
        }
        var first = Math.ceil(rangeStart / stepMs) * stepMs;
        for (var t = first; t <= rangeEnd; t += stepMs) {
            out.push({ t: t, pct: ((t - rangeStart) / (rangeEnd - rangeStart)) * 100 });
        }
        return out;
    }

    // Items playing at time t (optionally in one lane), latest-started first.
    function itemAt(items, t, laneId) {
        return items.filter(function (it) {
            return it.startMs <= t && t < it.endMs && (!laneId || it.lane === laneId);
        }).sort(function (a, b) {
            return b.startMs - a.startMs;
        });
    }

    // Index of the chunk containing t, or -1.
    function chunkIndexAt(chunks, t) {
        for (var i = 0; i < chunks.length; i++) {
            if (t >= chunks[i][0] && t < chunks[i][1]) {
                return i;
            }
        }
        return -1;
    }

    // ---------------------------------------------------------------------
    // Formatting
    // ---------------------------------------------------------------------

    function makeFormatter(timeZone, withSeconds) {
        var opts = { hour: 'numeric', minute: '2-digit' };
        if (withSeconds) {
            opts.second = '2-digit';
        }
        if (timeZone) {
            opts.timeZone = timeZone;
        }
        var fmt;
        try {
            fmt = new Intl.DateTimeFormat('en-US', opts);
        } catch (e) {
            delete opts.timeZone;
            fmt = new Intl.DateTimeFormat('en-US', opts);
        }
        return function (ms) {
            return fmt.format(new Date(ms));
        };
    }

    // "Song: Green Day - She", but not "Ad: Ad: Tower Records" when the producer
    // already prefixed the label with its kind.
    function kindLabel(it) {
        var name = KIND_NAME[it.kind] || it.kind;
        var prefixed = it.label.indexOf(':') > 0 && it.label.length > name.length;
        return prefixed ? it.label : name + ': ' + it.label;
    }

    function describeItem(it, fmt) {
        var text = fmt(it.startMs) + ' to ' + fmt(it.endMs) + ', ' + kindLabel(it);
        if (it.sublabel) {
            text += ' (' + it.sublabel + ')';
        }
        text += it.source === 'actual' ? ', played' : ', scheduled';
        return text;
    }

    // ---------------------------------------------------------------------
    // DOM rendering
    // ---------------------------------------------------------------------

    function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) {
            node.className = cls;
        }
        if (text !== undefined && text !== null) {
            node.textContent = text;
        }
        return node;
    }

    function create(host, options) {
        if (!host) {
            throw new Error('StreamTimeline.create: host element is required');
        }
        var o = options || {};
        var state = {
            lanes: (o.lanes && o.lanes.length) ? o.lanes : DEFAULT_LANES,
            items: normalizeItems(o.items),
            durationMs: o.durationMs > 0 ? o.durationMs : 15 * MINUTE,
            chunkMs: o.chunkMs > 0 ? o.chunkMs : 0,
            windowStart: toMs(o.windowStart),
            playhead: toMs(o.playhead),
            live: !!o.live,
            now: typeof o.now === 'function' ? o.now : function () { return Date.now(); },
            latencyMs: o.latencyMs,
            toleranceMs: o.overlapToleranceMs >= 0 ? o.overlapToleranceMs : 4000,
            tickMs: o.tickMs > 0 ? o.tickMs : 0,
            title: o.title || '',
            emptyText: o.emptyText || 'Nothing to show for this window yet.',
            status: '',
            follow: true,
            currentKey: '',
            timer: null
        };
        var fmt = makeFormatter(o.timeZone, false);
        var fmtSec = makeFormatter(o.timeZone, true);
        if (typeof o.formatTime === 'function') {
            fmt = o.formatTime;
            fmtSec = o.formatTime;
        }

        // Skeleton.
        host.textContent = '';
        var rootEl = el('section', 'stl');
        rootEl.setAttribute('data-theme', o.theme || 'auto');
        rootEl.setAttribute('aria-label', o.ariaLabel || state.title || 'Stream timeline');
        if (state.chunkMs) {
            rootEl.classList.add('stl--chunked');
        }

        var head = el('div', 'stl-head');
        if (state.title) {
            head.appendChild(el('h3', 'stl-title', state.title));
        }
        var nowLine = el('p', 'stl-now');
        nowLine.setAttribute('aria-live', 'polite');
        head.appendChild(nowLine);
        var legend = el('span', 'stl-legend');
        legend.setAttribute('aria-hidden', 'true');
        legend.appendChild(el('span', 'stl-key stl-key--actual', 'played'));
        legend.appendChild(el('span', 'stl-key stl-key--planned', 'scheduled'));
        head.appendChild(legend);
        var toggle = el('button', 'stl-listtoggle', 'Show as list');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'false');
        head.appendChild(toggle);
        rootEl.appendChild(head);

        var visual = el('div', 'stl-visual');
        visual.setAttribute('aria-hidden', 'true');
        rootEl.appendChild(visual);

        var statusEl = el('p', 'stl-status');
        rootEl.appendChild(statusEl);

        var list = el('ol', 'stl-list');
        list.setAttribute('aria-label', (state.title || 'Timeline') + ' items with times');
        rootEl.appendChild(list);
        host.appendChild(rootEl);

        toggle.addEventListener('click', function () {
            var open = rootEl.classList.toggle('stl--list-open');
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.textContent = open ? 'Hide list' : 'Show as list';
        });

        function latency() {
            var l = typeof state.latencyMs === 'function' ? state.latencyMs() : state.latencyMs;
            return l > 0 ? l : 0;
        }

        function currentPlayhead() {
            if (state.live) {
                return state.now() - latency();
            }
            return state.playhead;
        }

        function windowStart(ph) {
            if (state.live && !state.chunkMs && isFinite(ph)) {
                return ph - state.durationMs;
            }
            if (isFinite(state.windowStart)) {
                return state.windowStart;
            }
            var base = isFinite(ph) ? ph : state.now();
            return base - state.durationMs;
        }

        function tickStep(spanMs) {
            if (state.tickMs) {
                return state.tickMs;
            }
            return spanMs <= 20 * MINUTE ? 5 * MINUTE : 15 * MINUTE;
        }

        function renderClip(c) {
            var it = c.item;
            var cls = 'stl-clip stl-k-' + it.kind + ' stl-s-' + it.source;
            if (c.continuesBefore) {
                cls += ' stl-cb';
            }
            if (c.continuesAfter) {
                cls += ' stl-ca';
            }
            var node = el('div', cls);
            node.style.left = c.leftPct.toFixed(3) + '%';
            node.style.width = c.widthPct.toFixed(3) + '%';
            node.style.top = 'calc(' + c.row + ' * var(--stl-clip-h))';
            node.title = describeItem(it, fmt);
            node.setAttribute('data-id', it.id);
            if (c.continuesBefore) {
                node.appendChild(el('span', 'stl-cue stl-cue--before', '<'));
            }
            var body = el('span', 'stl-clip-body');
            body.appendChild(el('span', 'stl-clip-label', it.label));
            if (it.sublabel) {
                body.appendChild(el('span', 'stl-clip-sub', it.sublabel));
            }
            node.appendChild(body);
            if (c.continuesAfter) {
                node.appendChild(el('span', 'stl-cue stl-cue--after', '>'));
            }
            return node;
        }

        function renderChunk(range, ph, isCurrent) {
            var chunk = el('div', 'stl-chunk' + (isCurrent ? ' stl-chunk--current' : ''));
            if (state.chunkMs) {
                chunk.appendChild(el('div', 'stl-chunk-label', fmt(range[0]) + ' - ' + fmt(range[1])));
            }
            // Two columns: the lane labels stay put, the tracks scroll
            // horizontally inside their own frame on narrow screens. (A sticky
            // label inside one grid cannot work: sticky never leaves its cell.)
            var body = el('div', 'stl-body');
            var labels = el('div', 'stl-labels');
            var scroller = el('div', 'stl-scroll');
            var grid = el('div', 'stl-grid');

            // Axis.
            labels.appendChild(el('div', 'stl-corner'));
            var axis = el('div', 'stl-axis');
            tickMarks(range[0], range[1], tickStep(range[1] - range[0])).forEach(function (tk) {
                var t = el('span', 'stl-tick', fmt(tk.t));
                t.style.left = tk.pct.toFixed(3) + '%';
                if (tk.pct > 92) {
                    t.classList.add('stl-tick--end');
                } else if (tk.pct < 8) {
                    t.classList.add('stl-tick--start');
                }
                axis.appendChild(t);
            });
            grid.appendChild(axis);

            layoutChunk(state.items, state.lanes, range[0], range[1], state.toleranceMs).forEach(function (row) {
                var height = 'calc(' + row.rows + ' * var(--stl-clip-h))';
                var label = el('div', 'stl-lane-label');
                label.appendChild(el('span', 'stl-lane-full', row.lane.label));
                label.appendChild(el('span', 'stl-lane-short', row.lane.short || row.lane.label));
                label.setAttribute('data-lane', row.lane.id);
                label.style.height = height;
                labels.appendChild(label);
                var track = el('div', 'stl-track');
                track.setAttribute('data-lane', row.lane.id);
                track.style.height = height;
                row.clips.forEach(function (c) {
                    track.appendChild(renderClip(c));
                });
                grid.appendChild(track);
            });

            var overlay = el('div', 'stl-overlay');
            if (isCurrent && isFinite(ph) && ph >= range[0] && ph <= range[1]) {
                var pct = ((ph - range[0]) / (range[1] - range[0])) * 100;
                var phEl = el('div', 'stl-playhead');
                phEl.style.left = pct.toFixed(3) + '%';
                var tag = el('span', 'stl-playhead-tag', fmtSec(ph));
                if (pct < 15) {
                    tag.classList.add('stl-playhead-tag--right');
                }
                phEl.appendChild(tag);
                overlay.appendChild(phEl);
                grid.setAttribute('data-playhead-pct', pct.toFixed(3));
            }
            grid.appendChild(overlay);
            scroller.appendChild(grid);
            body.appendChild(labels);
            body.appendChild(scroller);
            chunk.appendChild(body);
            return chunk;
        }

        function renderList() {
            list.textContent = '';
            state.items.forEach(function (it) {
                var li = el('li', 'stl-list-item stl-s-' + it.source);
                var t1 = el('time', null, fmt(it.startMs));
                t1.setAttribute('datetime', new Date(it.startMs).toISOString());
                var t2 = el('time', null, fmt(it.endMs));
                t2.setAttribute('datetime', new Date(it.endMs).toISOString());
                li.appendChild(t1);
                li.appendChild(document.createTextNode(' - '));
                li.appendChild(t2);
                var text = ' ' + kindLabel(it) + (it.sublabel ? ' (' + it.sublabel + ')' : '');
                li.appendChild(document.createTextNode(text));
                li.appendChild(el('span', 'stl-list-src', it.source === 'actual' ? 'played' : 'scheduled'));
                list.appendChild(li);
            });
            if (!state.items.length) {
                list.appendChild(el('li', 'stl-list-item', state.emptyText));
            }
        }

        function updateNowLine(ph) {
            if (!isFinite(ph)) {
                return;
            }
            var playing = itemAt(state.items, ph);
            var music = itemAt(state.items, ph, 'music')[0];
            var top = playing[0];
            var pick = music || top;
            var key = pick ? pick.id + (top ? '|' + top.id : '') : '';
            if (key === state.currentKey) {
                return;
            }
            state.currentKey = key;
            if (!pick) {
                nowLine.textContent = '';
                return;
            }
            var text = 'Now: ' + pick.label;
            if (top && top !== pick) {
                text += ' - with ' + kindLabel(top);
            }
            nowLine.textContent = text;
        }

        // Keep the play-head in view when the track is scrolled (phone width).
        function followPlayhead() {
            if (!state.follow) {
                return;
            }
            var grids = visual.querySelectorAll('.stl-grid[data-playhead-pct]');
            Array.prototype.forEach.call(grids, function (grid) {
                var scroller = grid.parentNode;
                if (!scroller || scroller.scrollWidth <= scroller.clientWidth) {
                    return;
                }
                var pct = parseFloat(grid.getAttribute('data-playhead-pct'));
                var x = (grid.scrollWidth * pct) / 100;
                scroller.scrollLeft = Math.max(0, x - scroller.clientWidth * 0.75);
            });
        }

        function render() {
            var ph = currentPlayhead();
            var ws = windowStart(ph);
            var chunks = chunkRanges(ws, state.durationMs, state.chunkMs);
            var currentIdx = chunks.length === 1 ? 0 : chunkIndexAt(chunks, ph);
            visual.textContent = '';
            chunks.forEach(function (range, i) {
                visual.appendChild(renderChunk(range, ph, i === currentIdx));
            });
            statusEl.textContent = state.status || (state.items.length ? '' : state.emptyText);
            updateNowLine(ph);
            followPlayhead();
        }

        function start() {
            stop();
            if (state.live && typeof setInterval === 'function') {
                state.timer = setInterval(render, o.tickIntervalMs > 0 ? o.tickIntervalMs : 1000);
            }
        }

        function stop() {
            if (state.timer) {
                clearInterval(state.timer);
                state.timer = null;
            }
        }

        renderList();
        render();
        start();

        return {
            version: VERSION,
            setItems: function (items) {
                state.items = normalizeItems(items);
                state.currentKey = '';
                renderList();
                render();
            },
            setPlayhead: function (t) {
                state.playhead = toMs(t);
                render();
            },
            setWindow: function (startT, durationMs) {
                state.windowStart = toMs(startT);
                if (durationMs > 0) {
                    state.durationMs = durationMs;
                }
                render();
            },
            setLive: function (live) {
                state.live = !!live;
                start();
                render();
            },
            setStatus: function (text) {
                state.status = text || '';
                render();
            },
            setFollow: function (follow) {
                state.follow = !!follow;
            },
            render: render,
            destroy: function () {
                stop();
                host.textContent = '';
            }
        };
    }

    return {
        VERSION: VERSION,
        DEFAULT_LANES: DEFAULT_LANES,
        KIND_LANE: KIND_LANE,
        create: create,
        // pure helpers, exported for tests and hosts
        toMs: toMs,
        normalizeItems: normalizeItems,
        clipToRange: clipToRange,
        assignSubLanes: assignSubLanes,
        chunkRanges: chunkRanges,
        layoutChunk: layoutChunk,
        tickMarks: tickMarks,
        itemAt: itemAt,
        chunkIndexAt: chunkIndexAt,
        describeItem: describeItem,
        makeFormatter: makeFormatter
    };
});
