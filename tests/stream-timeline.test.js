// Unit tests for js/stream-timeline.js pure layout functions.
// Run: node --test tests/   (zero dependencies; Node >= 18)
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ST = require(path.join(__dirname, '..', 'js', 'stream-timeline.js'));
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'stream-timeline-contract.json'), 'utf8'));

const MIN = 60000;
const T0 = Date.parse('2026-12-05T22:00:00Z');

function item(id, startMin, endMin, extra) {
    return Object.assign({ id, kind: 'song', lane: 'music', start: T0 + startMin * MIN, end: T0 + endMin * MIN, label: id }, extra || {});
}

test('normalizeItems drops unusable rows, defaults lane by kind, sorts', () => {
    const out = ST.normalizeItems([
        item('b', 5, 6),
        { id: 'bad', start: 'nope', end: T0 },
        item('zero', 3, 3),
        { id: 'ad', kind: 'spot', start: T0, end: T0 + MIN, label: 'Ad: Tower Records' },
        null
    ]);
    assert.deepEqual(out.map((i) => i.id), ['ad', 'b']);
    assert.equal(out[0].lane, 'ads');
    assert.equal(out[0].source, 'planned');
});

test('normalizeItems accepts ISO strings from the API contract', () => {
    const out = ST.normalizeItems(FIXTURE.expected_planned);
    assert.equal(out.length, FIXTURE.expected_planned.length);
    assert.equal(out[0].startMs, Date.parse('2026-12-05T22:00:00.000Z'));
    assert.ok(out.every((i) => ['music', 'dj', 'ads', 'scenes'].includes(i.lane)));
});

test('clipToRange: fully inside, overlapping both edges, outside', () => {
    const it = ST.normalizeItems([item('x', 2, 4)])[0];
    const c = ST.clipToRange(it, T0, T0 + 10 * MIN);
    assert.equal(c.leftPct, 20);
    assert.equal(c.widthPct, 20);
    assert.equal(c.continuesBefore, false);
    assert.equal(c.continuesAfter, false);

    const long = ST.normalizeItems([item('long', -3, 13)])[0];
    const c2 = ST.clipToRange(long, T0, T0 + 10 * MIN);
    assert.equal(c2.leftPct, 0);
    assert.equal(c2.widthPct, 100);
    assert.equal(c2.continuesBefore, true);
    assert.equal(c2.continuesAfter, true);

    assert.equal(ST.clipToRange(it, T0 + 4 * MIN, T0 + 10 * MIN), null, 'end is exclusive');
    assert.equal(ST.clipToRange(it, T0 + 5 * MIN, T0 + 5 * MIN), null, 'empty range');
});

test('chunkRanges: an hour as four 15-minute rows', () => {
    const rows = ST.chunkRanges(T0, 60 * MIN, 15 * MIN);
    assert.equal(rows.length, 4);
    assert.deepEqual(rows[1], [T0 + 15 * MIN, T0 + 30 * MIN]);
    assert.deepEqual(rows[3][1], T0 + 60 * MIN);
    assert.deepEqual(ST.chunkRanges(T0, 15 * MIN, 0), [[T0, T0 + 15 * MIN]]);
    assert.deepEqual(ST.chunkRanges(T0, 15 * MIN, 30 * MIN), [[T0, T0 + 15 * MIN]]);
    assert.deepEqual(ST.chunkRanges(T0, 0, 15 * MIN), []);
});

test('wrapping: a clip crossing a chunk boundary appears in both rows with cues', () => {
    // Fishbone 14:25:24 - 14:32:31 crosses the 14:30 boundary.
    const items = ST.normalizeItems(FIXTURE.expected_planned);
    const rows = ST.chunkRanges(T0, 60 * MIN, 15 * MIN);
    const lanes = ST.DEFAULT_LANES;
    const row2 = ST.layoutChunk(items, lanes, rows[1][0], rows[1][1], 4000);
    const row3 = ST.layoutChunk(items, lanes, rows[2][0], rows[2][1], 4000);
    const fishIn = (row) => row.find((l) => l.lane.id === 'music').clips.find((c) => c.item.label.startsWith('Fishbone'));
    const a = fishIn(row2);
    const b = fishIn(row3);
    assert.ok(a && b, 'clip shows in both rows');
    assert.equal(a.continuesAfter, true);
    assert.equal(a.continuesBefore, false);
    assert.equal(b.continuesBefore, true);
    assert.equal(b.continuesAfter, false);
    assert.equal(b.leftPct, 0);
    // 14:30:00 -> 14:32:31 is 151 s of a 900 s row.
    assert.ok(Math.abs(b.widthPct - (151 / 900) * 100) < 1e-9);
    // The scene slot 14:29:01 - 14:32:31 also wraps, on its own lane.
    const sceneB = row3.find((l) => l.lane.id === 'scenes').clips[0];
    assert.equal(sceneB.continuesBefore, true);
});

test('assignSubLanes: crossfade within tolerance stays on one row, talk-over stacks', () => {
    const songs = ST.normalizeItems([item('a', 0, 3), item('b', 3 - 3 / 60, 6)]); // 3 s crossfade
    assert.equal(ST.assignSubLanes(songs, 4000).rows, 1);
    assert.equal(ST.assignSubLanes(songs, 0).rows, 2, 'zero tolerance stacks the crossfade');

    const talk = ST.normalizeItems([
        item('dj1', 0, 0.5, { lane: 'dj', kind: 'dj' }),
        item('dj2', 0.25, 1, { lane: 'dj', kind: 'dj' }),
        item('dj3', 0.4, 0.6, { lane: 'dj', kind: 'dj' })
    ]);
    const packed = ST.assignSubLanes(talk, 4000);
    assert.equal(packed.rows, 3);
    assert.deepEqual(packed.clips.map((c) => c.row), [0, 1, 2]);
});

test('assignSubLanes reuses the first free row', () => {
    const items = ST.normalizeItems([item('a', 0, 2), item('b', 1, 3), item('c', 2.5, 4)]);
    const packed = ST.assignSubLanes(items, 0);
    assert.equal(packed.rows, 2);
    assert.deepEqual(packed.clips.map((c) => c.row), [0, 1, 0]);
});

test('layoutChunk routes unknown lanes to the first lane and keeps lane order', () => {
    const items = ST.normalizeItems([item('x', 1, 2, { lane: 'nowhere' })]);
    const rows = ST.layoutChunk(items, ST.DEFAULT_LANES, T0, T0 + 15 * MIN, 0);
    assert.deepEqual(rows.map((r) => r.lane.id), ['music', 'dj', 'ads', 'scenes']);
    assert.equal(rows[0].clips.length, 1);
});

test('DJ talk-over lands on the DJ lane overlapping the song intro', () => {
    const items = ST.normalizeItems(FIXTURE.expected_planned);
    const rows = ST.layoutChunk(items, ST.DEFAULT_LANES, T0 + 15 * MIN, T0 + 30 * MIN, 4000);
    const dj = rows.find((r) => r.lane.id === 'dj').clips.find((c) => c.item.label === 'DJ: Chloe');
    const song = rows.find((r) => r.lane.id === 'music').clips.find((c) => c.item.label.startsWith('Green Day'));
    assert.ok(dj.leftPct < song.leftPct && song.leftPct < dj.leftPct + dj.widthPct);
});

test('tickMarks align to whole steps', () => {
    const ticks = ST.tickMarks(T0 + 2 * MIN, T0 + 17 * MIN, 5 * MIN);
    assert.deepEqual(ticks.map((t) => (t.t - T0) / MIN), [5, 10, 15]);
    assert.ok(Math.abs(ticks[0].pct - 20) < 1e-9);
});

test('itemAt and chunkIndexAt', () => {
    const items = ST.normalizeItems(FIXTURE.expected_listener_window);
    const at = Date.parse('2026-12-05T22:30:00Z');
    assert.deepEqual(ST.itemAt(items, at).map((i) => i.label), ['Scene: Meet the Station']);
    assert.deepEqual(ST.itemAt(items, at, 'music'), [], 'scene replaced the song for this listener');
    const rows = ST.chunkRanges(T0, 60 * MIN, 15 * MIN);
    assert.equal(ST.chunkIndexAt(rows, at), 2);
    assert.equal(ST.chunkIndexAt(rows, T0 + 60 * MIN), -1);
});

test('describeItem gives the accessible text with times and planned/played', () => {
    const fmt = ST.makeFormatter('America/Los_Angeles', false);
    const it = ST.normalizeItems([FIXTURE.expected_listener_window.find((i) => i.lane === 'scenes')])[0];
    assert.equal(ST.describeItem(it, fmt), '2:29 PM to 2:32 PM, Scene: Meet the Station, played');
    const ad = ST.normalizeItems([FIXTURE.expected_planned.find((i) => i.label === 'Ad: Tower Records')])[0];
    assert.equal(ST.describeItem(ad, fmt), '2:13 PM to 2:15 PM, Ad: Tower Records (Psa designated driver), scheduled');
});

test('no emoji or non-ASCII in the widget sources', () => {
    for (const f of ['js/stream-timeline.js', 'css/stream-timeline.css']) {
        const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
        assert.ok(/^[\x00-\x7f]*$/.test(src), f + ' must stay ASCII');
    }
});
