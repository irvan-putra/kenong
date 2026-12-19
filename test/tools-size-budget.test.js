// The size budget: what the page costs a phone, and what happens when it grows past its number.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assetsOf, check, main, measure, measurePage, report, sizeOf, write } from '../tools/size_budget.js';

async function site(files) {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-size-'));
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(dir, name), body);
  }
  return dir;
}

test('the size budget reads the files a page loads and leaves the rest alone', () => {
  assert.deepEqual(assetsOf('<script src="app.js"></script><link rel="stylesheet" href="page.css">'), ['app.js', 'page.css']);
  assert.deepEqual(assetsOf('<script src="/abs.js"></script><link rel="stylesheet" href="https://cdn/x.css"><script src="https://cdn/y.js"></script>'), []);
});

test('the size budget measures a page with its assets, raw and gzip', async () => {
  const body = '<script src="app.js"></script>';
  const dir = await site({ 'index.html': body, 'app.js': 'let a = 1;\n' });
  const html = sizeOf(dir, 'index.html');
  assert.equal(html.raw, body.length);
  assert.ok(html.gzip > 0);
  const page = measurePage(dir, 'index.html');
  assert.equal(page.files['app.js'].raw, 11);
  assert.equal(page.total.raw, body.length + 11);
  assert.deepEqual(Object.keys(measure(dir)), ['index.html']);
});

test('size budget fails a page over its total', () => {
  const pages = { 'index.html': { total: { raw: 1000, gzip: 400 }, files: {} } };
  const { problems, warnings } = check(pages, { pages: { 'index.html': { total: { raw: 900, gzip: 500 } } } });
  assert.deepEqual(problems, ['index.html: raw 1000 is over its budget of 900']);
  assert.deepEqual(warnings, []);
});

test('size budget warns in the band before the breach', () => {
  const pages = { 'index.html': { total: { raw: 950, gzip: 400 }, files: {} } };
  const { problems, warnings } = check(pages, { pages: { 'index.html': { total: { raw: 1000, gzip: 500 } } } });
  assert.deepEqual(problems, []);
  assert.deepEqual(warnings, ['index.html: raw at 95% of its budget']);
});

test('size budget names a page with no budget, and a budget with no page', () => {
  const pages = { 'index.html': { total: { raw: 10, gzip: 10 }, files: {} } };
  const { problems } = check(pages, { pages: { 'gone.html': { total: { raw: 10, gzip: 10 } } } });
  assert.deepEqual(problems, ['index.html: no budget (10 bytes)', 'gone.html: budgeted but not published']);
});

test('size budget writes today numbers plus the headroom', () => {
  const pages = { 'index.html': { total: { raw: 1000, gzip: 400 }, files: { 'index.html': { raw: 1000, gzip: 400 } } } };
  const written = write(pages, { headroom_pct: 15, pages: {} });
  assert.equal(written.pages['index.html'].total.raw, 1150);
  assert.equal(written.pages['index.html'].total.gzip, 460);
  assert.equal(written.warn_pct, 90);
});

test('size budget reports every file and the page total', () => {
  const text = report({ 'index.html': { total: { raw: 30, gzip: 20 }, files: { 'index.html': { raw: 30, gzip: 20 } } } });
  assert.match(text, /index\.html {2}raw 30 {2}gzip 20/);
  assert.match(text, /index\.html {2}total raw 30 {2}gzip 20/);
});

test('size budget fails the run when a page is over, and passes inside it', async () => {
  const dir = await site({ 'index.html': '<p>hello</p>' });
  const configPath = join(dir, 'budget.json');
  await writeFile(configPath, JSON.stringify({ headroom_pct: 15, pages: { 'index.html': { total: { raw: 10, gzip: 10 } } } }));
  const opts = { build: () => {}, dir, configPath };
  assert.equal(await main([], opts), 1);
  await writeFile(configPath, JSON.stringify({ headroom_pct: 15, pages: { 'index.html': { total: { raw: 1000, gzip: 1000 } } } }));
  assert.equal(await main([], opts), 0);
});

test('size budget --write measures the page and writes the config', async () => {
  const dir = await site({ 'index.html': '<p>hello</p>' });
  const configPath = join(dir, 'budget.json');
  await writeFile(configPath, JSON.stringify({ headroom_pct: 15, pages: {} }));
  assert.equal(await main(['--write'], { build: () => {}, dir, configPath }), 0);
  const written = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(written.pages['index.html'].total.raw, Math.ceil(('<p>hello</p>'.length * 115) / 100));
});

test('size budget prints a page in the warn band and still passes it', async () => {
  const dir = await site({ 'index.html': '<p>hello</p>' });
  const configPath = join(dir, 'budget.json');
  const raw = '<p>hello</p>'.length;
  await writeFile(configPath, JSON.stringify({ headroom_pct: 15, warn_pct: 90, pages: { 'index.html': { total: { raw, gzip: 1000 } } } }));
  assert.equal(await main([], { build: () => {}, dir, configPath }), 0);
});

test('size budget builds the page itself when nothing is handed in', async () => {
  const dir = await site({ 'index.html': '<p>hello</p>' });
  const configPath = join(dir, 'budget.json');
  await writeFile(configPath, JSON.stringify({ headroom_pct: 15, pages: { 'index.html': { total: { raw: 1000, gzip: 1000 } } } }));
  assert.equal(await main([], { dir, configPath }), 0);
});
