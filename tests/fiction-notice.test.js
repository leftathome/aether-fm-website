// Fiction notice (owner 12-23): the exact text sits in the web player block and in every page footer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const NOTICE = 'Aether FM is a work of fiction. Its DJs, businesses and advertisers are invented; '
  + 'any resemblance to real ones is coincidental.';
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\s+/g, ' ');
const between = (html, open, close) => {
  const i = html.indexOf(open);
  assert.ok(i >= 0, `missing ${open}`);
  return html.slice(i, html.indexOf(close, i));
};

test('the web player shows the fiction notice', () => {
  assert.ok(between(read('index.html'), '<div class="player-preview">', '</section>').includes(NOTICE));
});

for (const page of ['index.html', 'profile.html']) {
  test(`${page} footer carries the fiction notice`, () => {
    assert.ok(between(read(page), '<footer>', '</footer>').includes(NOTICE));
  });
}
