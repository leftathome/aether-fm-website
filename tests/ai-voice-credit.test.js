// Owner 12-27 'Add both' (aether-fm-xyma): the AI-voices line sits next to the fiction notice (web player block and
// every page footer), and the Boson Higgs Audio 2 Community License 1.b.i(B) attribution sits in every page footer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const AI_LINE = 'The station\'s DJs and other voices are AI-generated.';
// The licence's 1.b.i(B) wording (higgs-model-LICENSE@108401 line 21), owner 12-27: stray '".' dropped, rest as written.
const HIGGS_CREDIT = 'Built with Higgs Materials licensed from Boson AI USA, Inc., Copyright Boson AI USA, Inc., '
  + 'All Rights Reserved and Meta Llama 3 licensed under the Meta Llama 3 Community License, '
  + 'Copyright Meta Platforms, Inc., All Right Reserved based on Meta Llama 3';
const crypto = require('node:crypto');
// Owner 12-27, built from his words; his last sentence kept as he wrote it (first letter capitalised).
const ABOUT = 'Aether FM is designed to use AI-generated content "just in time", so that a small team of people can '
  + 'craft and maintain a 24/7 station that doesn\'t require actual 24/7 staffing. In order for the environmental '
  + 'storytelling part of the experiment to work, the environment has to work.';
const ABOUT_LINE = 'Aether FM uses AI-generated content "just in time", so a small team of people can craft and '
  + 'maintain a 24/7 station.';
// The licence texts as read by higgs-ci (REPORT-9h51.1.md): Boson weights pin 10840182, meta-llama/llama3 @ a0940f9.
const LICENCES = [
  ['licences/boson-higgs-audio-2-community-license.txt',
    '8b2e018eeb3967a4636ccc57528440b33c14dd6e02ad67571fc7759489dde9a0'],
  ['licences/meta-llama-3-community-license.txt',
    '4fa551d4f938f68b8c1e6afa9d28befb70e3f33f75d0753248d530364aeea40f'],
];
const raw = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const unescape = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\s+/g, ' ');
const between = (html, open, close) => {
  const i = html.indexOf(open);
  assert.ok(i >= 0, `missing ${open}`);
  return html.slice(i, html.indexOf(close, i));
};

test('the web player shows the AI-voices line', () => {
  assert.ok(between(read('index.html'), '<div class="player-preview">', '</section>').includes(AI_LINE));
});

for (const page of ['index.html', 'profile.html']) {
  test(`${page} footer carries the AI-voices line and the Higgs credit`, () => {
    const footer = between(read(page), '<footer>', '</footer>');
    assert.ok(footer.includes(AI_LINE), 'AI-voices line');
    assert.ok(footer.includes(HIGGS_CREDIT), 'Higgs credit');
    assert.ok(footer.includes(ABOUT_LINE), 'about summary line');
    assert.ok(between(footer, '<p class="about-line">', '</p>').includes('href="/licences.html#about"'), 'summary links the about section');
    assert.ok(between(footer, '<p class="voice-credit">', '</p>').includes('href="/licences.html"'), 'credit links the licences page');
  });
}

for (const [file, sha] of LICENCES) {
  test(`${file} is the exact licence text and licences.html shows it verbatim`, () => {
    const text = raw(file);
    assert.strictEqual(crypto.createHash('sha256').update(text).digest('hex'), sha);
    const pres = [...raw('licences.html').matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => unescape(m[1]));
    assert.ok(pres.includes(text), 'verbatim in a <pre> block');
  });
}

test('licences.html opens with the About the station paragraph', () => {
  const about = between(read('licences.html'), '<section id="about">', '</section>');
  assert.ok(about.includes('<h2>About the station</h2>'));
  assert.ok(about.includes(ABOUT));
});
