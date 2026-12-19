// The accessibility check: the part that reasons about a page without a browser, and the two
// answers a page can give. The driver itself needs a browser and is exercised by `npm run a11y`.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditOne, axeInPage, cleanup, devtoolsUrl, pageCdp } from '../tools/a11y_browser.js';
import { entry, main, pagesUnder, report } from '../tools/a11y_check.js';

function violation(id) {
  return { id, impact: 'serious', nodes: [{}, {}], help: 'fix ' + id };
}

test('the accessibility browser reads the DevTools address out of what the browser prints', () => {
  let seen = null;
  devtoolsUrl('some line\nDevTools listening on ws://127.0.0.1:9222/devtools/browser/abc\nmore', (url) => {
    seen = url;
  });
  assert.equal(seen, 'ws://127.0.0.1:9222/devtools/browser/abc');
  let called = false;
  devtoolsUrl('nothing here', () => {
    called = true;
  });
  assert.equal(called, false);
});

test('the accessibility audit answers with the violations, or with why it could not read the page', async () => {
  const ok = await auditOne({ rel: 'index.html', base: '.tools/page', axe: async () => [violation('html-has-lang')], axeSource: '', send: async () => ({}), navigate: async () => {} });
  assert.equal(ok.file, '.tools/page/index.html');
  assert.equal(ok.violations.length, 1);
  assert.equal(ok.error, null);
  const failed = await auditOne({
    rel: 'index.html',
    axe: async () => {
      throw new Error('the browser went away');
    },
    axeSource: '',
    send: async () => ({}),
    navigate: async () => {},
  });
  assert.equal(failed.file, 'index.html');
  assert.equal(failed.error, 'the browser went away');
});

test('axe runs in the page after navigating, and refuses an empty answer', async () => {
  let navigated = false;
  const cdp = { navigate: async () => (navigated = true), send: async () => ({ result: { result: { value: { violations: [violation('region')] } } } }) };
  assert.deepEqual(await axeInPage(cdp, 'source'), [violation('region')]);
  assert.equal(navigated, true);
  const empty = { navigate: async () => {}, send: async () => ({ result: {} }) };
  await assert.rejects(() => axeInPage(empty, 'source'), /axe answered with nothing/);
  const wrong = { navigate: async () => {}, send: async () => ({ result: { result: { value: { other: [] } } } }) };
  await assert.rejects(() => axeInPage(wrong, 'source'), /axe answered with nothing/);
});

test('every page call carries its own session', async () => {
  const calls = [];
  const cdp = pageCdp(
    async (method, params, sessionId) => calls.push({ method, params, sessionId }),
    'session-1',
    async () => {},
  );
  await cdp.send('Runtime.evaluate', { expression: '1' });
  assert.deepEqual(calls, [{ method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'session-1' }]);
});

test('a profile that will not delete does not fail the check', () => {
  let asked = null;
  cleanup('/tmp/profile', (dir, o) => {
    asked = { dir, o };
  });
  assert.equal(asked.dir, '/tmp/profile');
  assert.equal(asked.o.force, true);
  assert.doesNotThrow(() =>
    cleanup('/tmp/profile', () => {
      throw new Error('still writing');
    }),
  );
});

test('the accessibility check lists the pages it will audit, skipping the ones that are not pages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-a11y-'));
  await mkdir(join(dir, 'approve', 'key'), { recursive: true });
  await mkdir(join(dir, 'data'), { recursive: true });
  await mkdir(join(dir, 'deep'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<p>x</p>');
  await writeFile(join(dir, 'approve', 'key', 'image.html'), '<p>image route</p>');
  await writeFile(join(dir, 'data', 'state.html'), '<p>data</p>');
  await writeFile(join(dir, 'deep', 'other.html'), '<p>y</p>');
  await writeFile(join(dir, 'notes.md'), '# not a page');
  assert.deepEqual(pagesUnder(dir), ['deep/other.html', 'index.html']);
  assert.deepEqual(pagesUnder(join(dir, 'missing')), []);
});

test('the accessibility check turns an audit into findings', async () => {
  const result = await main({
    pages: ['index.html'],
    audit: async (pages) => pages.map((file) => ({ file, violations: [violation('region')], error: null })),
  });
  assert.equal(result.pages, 1);
  assert.deepEqual(result.findings, [{ file: 'index.html', rule: 'region', impact: 'serious', nodes: 2, help: 'fix region' }]);
  assert.equal(result.error, null);
});

test('the accessibility check fails when a page could not be read', async () => {
  const result = await main({ pages: ['index.html'], audit: async () => [{ file: 'index.html', violations: [], error: 'no browser' }] });
  assert.equal(result.error, 'index.html: no browser');
});

test('the accessibility check fails when there is no page at all', async () => {
  const result = await main({ pages: [] });
  assert.deepEqual(result, { pages: 0, findings: [], error: 'the accessibility check found no page' });
});

test('the accessibility report names each violation and counts them', () => {
  assert.equal(report({ pages: 1, findings: [{ file: 'index.html', rule: 'region', impact: 'moderate', nodes: 1, help: 'wrap it' }], error: null }), 1);
  assert.equal(report({ pages: 1, findings: [], error: null }), 0);
  assert.equal(report({ pages: 0, findings: [], error: 'nothing to read' }), 1);
});

test('the accessibility check audits one page when asked for one', async () => {
  let asked = null;
  const code = await entry(['--page', 'index.html'], {
    audit: async (pages) => {
      asked = pages;
      return pages.map((file) => ({ file, violations: [], error: null }));
    },
  });
  assert.deepEqual(asked, ['index.html']);
  assert.equal(code, 0);
});

test('the page server serves the page, its images, and nothing else', async () => {
  const { pageServer } = await import('../tools/a11y_browser.js');
  const dir = await mkdtemp(join(tmpdir(), 'kenong-a11y-'));
  const name = 'b'.repeat(64) + '.png';
  await mkdir(join(dir, 'approve', 'key', 'image'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<title>page</title>');
  await writeFile(join(dir, 'approve', 'key', 'image', name), 'png');
  const server = pageServer(dir);
  await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(undefined)));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /<title>page<\/title>/);
    const byKey = await fetch(base + '/approve/key/');
    assert.equal(await byKey.text(), '<title>page</title>');
    const image = await fetch(base + '/approve/key/image/' + name);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    const missing = await fetch(base + '/approve/key/image/' + 'c'.repeat(64) + '.jpg');
    assert.equal(missing.status, 404);
    const outside = await fetch(base + '/../../etc/passwd');
    assert.equal(outside.status, 404);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('the accessibility check builds the page when there is none yet', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kenong-a11y-'));
  const result = await main({ root, audit: async () => [] });
  assert.equal(result.error, 'the accessibility check found no page');
});

test('the accessibility check audits every page when it is not given one', async () => {
  const code = await entry([], { audit: async (pages) => pages.map((file) => ({ file, violations: [], error: null })) });
  assert.equal(code, 0);
});

test('the page server names a JPEG as one', async () => {
  const { pageServer } = await import('../tools/a11y_browser.js');
  const dir = await mkdtemp(join(tmpdir(), 'kenong-a11y-'));
  const name = 'd'.repeat(64) + '.jpg';
  await mkdir(join(dir, 'approve', 'key', 'image'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<title>page</title>');
  await writeFile(join(dir, 'approve', 'key', 'image', name), 'jpeg');
  const server = pageServer(dir);
  await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(undefined)));
  try {
    const image = await fetch('http://127.0.0.1:' + server.address().port + '/approve/key/image/' + name);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
  } finally {
    await new Promise((done) => server.close(done));
  }
});
