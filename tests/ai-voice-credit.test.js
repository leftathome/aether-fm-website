// Owner 12-27 'Add both' (aether-fm-xyma): the AI-voices line sits next to the fiction notice (web player block and
// every page footer), and the Boson Higgs Audio 2 Community License 1.b.i(B) attribution sits in every page footer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const AI_LINE = 'The station\'s DJs and other voices are AI-generated.';
// Verbatim from the licence, stray quote and period included (higgs-model-LICENSE@108401 line 21).
const HIGGS_CREDIT = 'Built with Higgs Materials licensed from Boson AI USA, Inc., Copyright Boson AI USA, Inc., '
  + 'All Rights Reserved and Meta Llama 3 licensed under the Meta Llama 3 Community License, '
  + 'Copyright Meta Platforms, Inc., All Right Reserved". based on Meta Llama 3';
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
  });
}
