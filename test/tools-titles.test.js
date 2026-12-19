// Every page needs a title.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, missingTitles, pagesUnder, titleOf } from '../tools/check_titles.js';

test('titles reads the text out of a title element', () => {
  assert.equal(titleOf('<title>Kenong</title>'), 'Kenong');
  assert.equal(titleOf('<title>\n  Kenong · queue\n</title>'), 'Kenong · queue');
  assert.equal(titleOf('<title>   </title>'), '');
  assert.equal(titleOf('<p>no title</p>'), null);
});

test('titles lists the HTML under a directory, nested and sorted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-titles-'));
  await mkdir(join(dir, 'deep'), { recursive: true });
  await writeFile(join(dir, 'b.html'), '<title>b</title>');
  await writeFile(join(dir, 'deep', 'a.html'), '<title>a</title>');
  await writeFile(join(dir, 'notes.md'), '# not a page');
  assert.deepEqual(pagesUnder(dir), ['b.html', 'deep/a.html']);
});

test('titles names the pages with no title', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-titles-'));
  await writeFile(join(dir, 'good.html'), '<title>good</title>');
  await writeFile(join(dir, 'bad.html'), '<p>no title</p>');
  assert.deepEqual(missingTitles(dir), ['bad.html']);
});

test('titles fails a directory with no page to check', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-titles-'));
  assert.equal(main([], { dir }), 1);
  assert.equal(main([], { dir: join(dir, 'missing') }), 1);
});

test('titles passes a page with a title and fails one without', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-titles-'));
  await writeFile(join(dir, 'good.html'), '<title>good</title>');
  assert.equal(main([], { dir }), 0);
  await writeFile(join(dir, 'bad.html'), '<p>no title</p>');
  assert.equal(main([], { dir }), 1);
});

test('titles reads its directory from the argument, and from the built page when given neither', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-titles-'));
  await writeFile(join(dir, 'good.html'), '<title>good</title>');
  assert.equal(main([dir], {}), 0);
  // The built page is a build artifact: naming it keeps this test off the build order.
  assert.equal(main([], { defaultDir: dir }), 0);
  assert.equal(main([], { defaultDir: join(dir, 'missing') }), 1);
});
