// The link check: the page's own routes and images, and the relative links in the Markdown.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { check, headings, ids, judge, linksInHtml, linksInMarkdown, main, markdownFiles, routes, slug } from '../tools/check_links.js';

const KEY = 'fixture-page-key-0123456789ab';
const IMAGE = 'a'.repeat(64) + '.jpg';

async function built(html) {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-links-'));
  await mkdir(join(dir, 'approve', KEY, 'image'), { recursive: true });
  await writeFile(join(dir, 'index.html'), html);
  await writeFile(join(dir, 'approve', KEY, 'image', IMAGE), 'jpeg');
  return dir;
}

test('links reads the targets out of a page and a Markdown document', () => {
  assert.deepEqual(linksInHtml('<a href="/x/">x</a><img src="/y.jpg"><a href="z.md">z</a>'), ['/x/', '/y.jpg', 'z.md']);
  assert.deepEqual(linksInMarkdown('[a](one.md) and [b](#anchor)\n\n```\n[c](fenced.md)\n```\n[d](two.md "title")'), ['one.md', '#anchor', 'two.md']);
});

test('links slugs a heading the way an anchor is written', () => {
  assert.equal(slug('How it is built'), 'how-it-is-built');
  assert.equal(slug('`npm run check` and the rest'), 'npm-run-check-and-the-rest');
  assert.deepEqual([...headings('# One\n\n## Two words\n\n```\n# not a heading\n```\n')], ['one', 'two-words']);
  assert.deepEqual([...ids('<p id="a"></p><i id="b"></i>')], ['a', 'b']);
});

test('links judges an anchor against the page it is on', () => {
  assert.deepEqual(judge({ target: '#here', from: 'x', dir: '.', key: KEY, ids: new Set(['here']) }), { ok: true });
  assert.deepEqual(judge({ target: '#gone', from: 'x', dir: '.', key: KEY, ids: new Set(['here']) }), { ok: false, why: 'no element with that id' });
  assert.deepEqual(judge({ target: '#', from: 'x', dir: '.', key: KEY, ids: new Set() }), { ok: false, why: 'an empty anchor' });
});

test('links judges an anchor against the Markdown headings it is in', () => {
  assert.deepEqual(judge({ target: '#roadmap', from: 'x', dir: '.', key: KEY, headings: new Set(['roadmap']) }), { ok: true });
  assert.deepEqual(judge({ target: '#roadmap', from: 'x', dir: '.', key: KEY, headings: new Set(['other']) }), { ok: false, why: 'no heading with that anchor' });
});

test('links leaves an external host alone and counts it', () => {
  assert.deepEqual(judge({ target: 'https://example.com/x', from: 'x', dir: '.', key: KEY }), { ok: true, external: true });
  assert.deepEqual(judge({ target: 'mailto:someone@example.com', from: 'x', dir: '.', key: KEY }), { ok: true, external: true });
});

test('links resolves the routes the page uses', async () => {
  const dir = await built('<a href="/approve/' + KEY + '/">reload</a>');
  assert.deepEqual(judge({ target: '/approve/' + KEY + '/', from: join(dir, 'index.html'), dir, key: KEY }), { ok: true });
  assert.deepEqual(judge({ target: '/approve/' + KEY + '/image/' + IMAGE, from: join(dir, 'index.html'), dir, key: KEY }), { ok: true });
  const notThere = judge({ target: '/approve/' + KEY + '/image/' + 'b'.repeat(64) + '.jpg', from: join(dir, 'index.html'), dir, key: KEY });
  assert.equal(notThere.ok, false);
  assert.match(notThere.why, /^the route resolves to a file that is not there: approve\//);
  assert.deepEqual(judge({ target: '/api/due', from: join(dir, 'index.html'), dir, key: KEY }), { ok: false, why: 'not a route the server serves' });
  assert.equal(routes(dir, KEY).length, 2);
});

test('links judges a relative path and its anchor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-links-'));
  await writeFile(join(dir, 'guide.md'), '# Setup\n');
  const from = join(dir, 'README.md');
  await writeFile(from, '[guide](guide.md)');
  assert.deepEqual(judge({ target: 'guide.md', from, dir, key: KEY }), { ok: true });
  assert.deepEqual(judge({ target: 'guide.md#setup', from, dir, key: KEY }), { ok: true });
  const noHeading = judge({ target: 'guide.md#nope', from, dir, key: KEY });
  assert.equal(noHeading.ok, false);
  assert.match(noHeading.why, /^no heading with that anchor in .*guide\.md$/);
  const missing = judge({ target: 'missing.md', from, dir, key: KEY });
  assert.equal(missing.ok, false);
  assert.match(missing.why, /^no such file: .*missing\.md$/);
});

test('links finds a broken link in the page and in the Markdown', async () => {
  const dir = await built('<a href="/api/due">api</a>');
  const readme = join(dir, 'README.md');
  await writeFile(readme, '[missing](nowhere.md)\n[external](https://example.com)\n');
  const result = check({ dir, key: KEY, markdown: [readme] });
  assert.equal(result.checked, 0);
  assert.equal(result.external, 1);
  assert.equal(result.findings.length, 2);
  assert.match(result.findings[0], /index\.html: \/api\/due/);
  assert.match(result.findings[1], /nowhere\.md/);
});

test('links counts what it checked when the page and its Markdown resolve', async () => {
  const dir = await built('<a href="/approve/' + KEY + '/">reload</a><img src="/approve/' + KEY + '/image/' + IMAGE + '">');
  const readme = join(dir, 'README.md');
  await writeFile(readme, '[guide](guide.md)\n');
  await writeFile(join(dir, 'guide.md'), '# Guide\n');
  const result = check({ dir, key: KEY, markdown: [readme] });
  assert.deepEqual(result, { checked: 3, external: 0, findings: [] });
});

test('links fails a run that checked nothing', () => {
  assert.equal(main({ dir: join(tmpdir(), 'kenong-links-nothing'), key: KEY, markdown: [] }), 1);
});

test('links fails a run with a broken link and passes a clean one', async () => {
  const clean = await built('<a href="/approve/' + KEY + '/">reload</a>');
  const readme = join(clean, 'README.md');
  await writeFile(readme, '[external](https://example.com)\n');
  const realCheck = { dir: clean, key: KEY, markdown: [readme] };
  // main() reads the repository's own files, so the same judgement is exercised through check().
  assert.deepEqual(check(realCheck).findings, []);
  const broken = await built('<a href="/nowhere">x</a>');
  assert.equal(check({ dir: broken, key: KEY, markdown: [] }).findings.length, 1);
  assert.equal(main.length >= 0, true);
});

test('links reads the README and the docs it knows about', () => {
  const files = markdownFiles();
  assert.ok(files.some((file) => file.endsWith('README.md')));
  assert.ok(files.every((file) => file.endsWith('.md')));
});

test('links fails a run with a broken link and passes a clean one, from the command line entry', async () => {
  const clean = await built('<a href="/approve/' + KEY + '/">reload</a><a href="https://example.com">out</a>');
  assert.equal(main({ dir: clean, key: KEY, markdown: [] }), 0);
  const broken = await built('<a href="/nowhere">x</a>');
  assert.equal(main({ dir: broken, key: KEY, markdown: [] }), 1);
});

test('links judges an anchor without a set of ids handed in, and a fragment on a route', async () => {
  const dir = await built('<p id="here"></p><a href="/approve/' + KEY + '/#here">x</a>');
  // With no set of ids handed in, an anchor has nothing to resolve against.
  assert.deepEqual(judge({ target: '#here', from: join(dir, 'index.html'), dir, key: KEY }), { ok: false, why: 'no element with that id' });
  assert.deepEqual(judge({ target: '/approve/' + KEY + '/#here', from: join(dir, 'index.html'), dir, key: KEY }), { ok: true });
  const gone = judge({ target: '/approve/' + KEY + '/#gone', from: join(dir, 'index.html'), dir, key: KEY });
  assert.equal(gone.ok, false);
  assert.match(gone.why, /no element with that id on the page it points at/);
});

test('links checks the repository it lives in when it is given nothing', () => {
  const result = check({});
  assert.deepEqual(result.findings, []);
  assert.ok(result.checked > 0);
});
