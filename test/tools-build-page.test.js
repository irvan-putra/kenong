// The page the page checks read: built from the fixture queue, the same way the server builds it.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { imageSize } from '../src/imagesize.js';
import { build, fixtureJpeg, PAGE_KEY } from '../tools/build_page.js';

test('the fixture page carries every card the page can show', async () => {
  const out = await mkdtemp(join(tmpdir(), 'kenong-build-'));
  const { html } = await build({ out });
  // Four cards, the ones that need an answer; the other three are one line each in the lists.
  for (const id of ['post-fixture-waiting', 'post-fixture-late', 'post-fixture-missed', 'post-fixture-by-hand']) {
    assert.match(html, new RegExp('data-post="' + id + '"'));
  }
  assert.equal(html.match(/data-post=/g).length, 4);
  assert.match(html, /Already approved, waiting for its slot on Saturday/);
  assert.match(html, /Posted at its slot through Instagram/);
  assert.match(html, /Skipped: the venue changed/);
  assert.match(html, /<title>Kenong · approval queue<\/title>/);
  assert.match(html, /<main>/);
  assert.match(html, new RegExp('/approve/' + PAGE_KEY + '/image/[0-9a-f]{64}\\.jpg'));
  assert.match(html, /4 posts need you\./);
});

test('the fixture page is byte-identical between builds', async () => {
  const first = await mkdtemp(join(tmpdir(), 'kenong-build-a-'));
  const second = await mkdtemp(join(tmpdir(), 'kenong-build-b-'));
  const a = await build({ out: first });
  const b = await build({ out: second });
  assert.equal(a.html, b.html);
});

test('the fixture image is written where the page points at it', async () => {
  const out = await mkdtemp(join(tmpdir(), 'kenong-build-'));
  const { html } = await build({ out });
  const name = html.match(/\/image\/([0-9a-f]{64}\.jpg)/)[1];
  const written = await stat(join(out, 'approve', PAGE_KEY, 'image', name));
  assert.ok(written.isFile());
});

test('the fixture JPEG carries the pixel size the page prints', () => {
  assert.deepEqual(imageSize(fixtureJpeg(1080, 1350)), { width: 1080, height: 1350 });
});

test('a build into another directory writes its page there', async () => {
  const out = await mkdtemp(join(tmpdir(), 'kenong-build-'));
  const { file } = await build({ out, key: 'another-key-0123456789abcdef' });
  assert.equal(file, join(out, 'index.html'));
  const html = await readFile(file, 'utf8');
  assert.match(html, /\/approve\/another-key-0123456789abcdef\/image\//);
});
