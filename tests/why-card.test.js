// Unit tests for js/why-card.js (aether-fm-hmt6.5): the pure parts. Run: node --test tests/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const WC = require(path.join(__dirname, '..', 'js', 'why-card.js'));

const PLAY = '3f0c2d1e-0000-4000-8000-000000000001';
const CARD = {
    play_id: PLAY,
    kind: 'song',
    sentences: ['Reached the top 10 in 1989.', 'It qualified on its own chart run.'],
    flags: { count: 3, days: 30 }
};

test('playIdOf reads a played item id and nothing else', () => {
    assert.equal(WC.playIdOf('play:' + PLAY), PLAY);
    assert.equal(WC.playIdOf('slot:' + PLAY), null, 'a planned item has no aired row');
    assert.equal(WC.playIdOf('play:not-a-uuid'), null);
    assert.equal(WC.playIdOf(null), null);
});

test('only an aired song is clickable', () => {
    assert.equal(WC.isCardItem('play:' + PLAY, 'stl-clip stl-k-song stl-s-actual'), true);
    assert.equal(WC.isCardItem('play:' + PLAY, 'stl-clip stl-k-scene stl-s-actual'), false, 'story scenes stay closed');
    assert.equal(WC.isCardItem('slot:' + PLAY, 'stl-clip stl-k-song stl-s-planned'), false);
});

test('flagLine is a plain count', () => {
    assert.equal(WC.flagLine(0), '');
    assert.equal(WC.flagLine(1), '1 listener flagged this song.');
    assert.equal(WC.flagLine(3), '3 listeners flagged this song.');
});

test('a logged-out view has the card and no flag form', () => {
    const v = WC.viewOf(CARD, false);
    assert.deepEqual(v.sentences, CARD.sentences);
    assert.equal(v.flagLine, '3 listeners flagged this song.');
    assert.equal(v.canFlag, false);
    assert.deepEqual(v.kinds, []);
});

test('a logged-in view offers the four kinds, with plain labels, for a song only', () => {
    const v = WC.viewOf(CARD, true);
    assert.equal(v.canFlag, true);
    assert.deepEqual(v.kinds.map((k) => k.value), ['anachronistic', 'wrong_recording', 'wrong_version', 'not_this_station']);
    assert.ok(v.kinds.every((k) => k.label && !k.label.includes('_')));
    assert.equal(WC.viewOf({ play_id: PLAY, kind: 'dj', sentences: ['A DJ line.'], flags: { count: 0 } }, true).canFlag, false);
});

test('flagResultText says what happened without echoing server text', () => {
    assert.match(WC.flagResultText(201, { status: 'flagged' }), /Thanks/);
    assert.match(WC.flagResultText(200, { status: 'already_flagged' }), /already/);
    assert.match(WC.flagResultText(429, {}), /20 flags/);
    assert.match(WC.flagResultText(401, {}), /sign in/i);
    assert.match(WC.flagResultText(500, { detail: '<script>' }), /try again/i);
    assert.ok(!WC.flagResultText(500, { detail: '<script>' }).includes('<script>'));
});
