// The browser half of the accessibility check: serve the built page, launch headless Chrome, drive
// it over the DevTools protocol with node's own WebSocket, and run axe-core in the page. Its own
// file because it is the part that cannot be unit-tested without a browser; tools/a11y_check.js
// holds the part that can, and the coverage gate names that one.
//
// The page is served over HTTP rather than opened as a file: its images are absolute routes
// (/approve/<key>/image/<name>), which a file:// page cannot resolve, and an audit of a page with
// broken images is an audit of a page nobody is served.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const AXE = join(HERE, '..', 'node_modules', 'axe-core', 'axe.min.js');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const PROFILE = 'kenong-a11y-';

/**
 * One rule the page breaks, in the shape axe reports it.
 * @typedef {object} Violation
 * @property {string} id the rule's name
 * @property {string} impact how much it costs a reader: minor, moderate, serious, critical
 * @property {object[]} nodes the elements it applies to
 * @property {string} help what to do about it
 */

/**
 * The two things a page needs from a browser, so the audit can be handed a fake one.
 * @typedef {object} Cdp
 * @property {(method: string, params?: any, sessionId?: string) => Promise<any>} send
 * @property {() => Promise<void>} navigate
 */

/**
 * One page's answer: the rules it breaks, or the reason it could not be read.
 * @typedef {{file: string, violations: Violation[], error: string|null}} Audit
 */

/**
 * The browser's DevTools address, read from the line it prints when it is ready.
 * @param {string} stderr what the browser has said so far
 * @param {(url: string) => void} onReady called with the address, once
 */
export function devtoolsUrl(stderr, onReady) {
  const m = String(stderr).match(/DevTools listening on (ws:\/\/\S+)/);
  if (m) {
    onReady(m[1]);
  }
}

/**
 * One page's audit, with the two answers a page can give: its violations, or the reason it could
 * not be read. Its own function so both answers run without a browser.
 * @param {{rel: string, base?: string, send: Cdp['send'], navigate: Cdp['navigate'], axe: (cdp: Cdp, axeSource: string) => Promise<Violation[]>, axeSource: string}} o
 * @returns {Promise<Audit>}
 */
export async function auditOne(o) {
  const base = o.base || '';
  const name = base ? base + '/' + o.rel : o.rel;
  try {
    const violations = await o.axe({ send: o.send, navigate: o.navigate }, o.axeSource);
    return { file: name, violations, error: null };
  } catch (e) {
    return { file: name, violations: [], error: e.message };
  }
}

/**
 * Remove the throwaway browser profile. The browser is still writing it when it is killed, so the
 * removal can fail, and a profile left behind in /tmp is not worth failing a check over.
 * @param {string} dir
 * @param {(dir: string, o: object) => void} rm
 */
export function cleanup(dir, rm) {
  try {
    rm(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // A leftover profile is not a finding.
  }
}

/**
 * Run axe against one page in a browser that is already running, and answer with its violations.
 * @param {Cdp} cdp
 * @param {string} axeSource
 * @returns {Promise<Violation[]>}
 */
export async function axeInPage(cdp, axeSource) {
  await cdp.navigate();
  const r = await cdp.send('Runtime.evaluate', {
    expression: axeSource + "\n;axe.run(document, {resultTypes:['violations']})",
    awaitPromise: true,
    returnByValue: true,
  });
  const value = r.result && r.result.result && r.result.result.value;
  if (!value || !Array.isArray(value.violations)) {
    throw new Error('axe answered with nothing');
  }
  return value.violations;
}

/**
 * The two calls one page needs, with its own session on every message. A DevTools call without the
 * session runs against the browser instead of the page, and axe then reads about:blank and finds
 * nothing wrong with it, which is a pass the check must never give.
 * @param {(method: string, params?: any, sessionId?: string) => Promise<any>} send
 * @param {string} sessionId
 * @param {() => Promise<void>} navigate
 * @returns {Cdp}
 */
export function pageCdp(send, sessionId, navigate) {
  return {
    send: (method, params) => send(method, params, sessionId),
    navigate,
  };
}

/**
 * A static server for the built page: the page itself, and the image routes it points at.
 * @param {string} dir the directory the page was built into
 * @returns {import('node:http').Server} a server, not yet listening
 */
export function pageServer(dir) {
  return http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://kenong.local').pathname);
    const route = /^\/approve\/[^/]+\/image\/([0-9a-f]{64}\.(?:jpg|png))$/.exec(pathname);
    const page = pathname === '/' || /^\/approve\/[^/]+\/$/.test(pathname);
    // Only what the build wrote: a file in the page directory, or an image on its own route.
    const file = page ? path.join(dir, 'index.html') : route ? path.join(dir, 'approve', pathname.split('/')[2], 'image', route[1]) : path.join(dir, pathname);
    const inside = path.resolve(file).startsWith(path.resolve(dir) + path.sep);
    if (!inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not here\n');
      return;
    }
    const type = file.endsWith('.png') ? 'image/png' : file.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8';
    const body = fs.readFileSync(file);
    response.writeHead(200, { 'content-type': type, 'content-length': body.length });
    response.end(body);
  });
}

/* c8 ignore start */
// The driver: one browser for every page, launched, attached, navigated and killed. Every line
// here needs a browser, which a unit test on a machine without one cannot supply, so the coverage
// gate does not hold this function. What can be reasoned about without a browser lives above it.
/**
 * One browser for every page: launch it, attach a tab per page, run axe, close it. Answers with a
 * list of `{file, violations}` and one `error` per page that could not be read.
 * @param {{root: string, pages: string[], base?: string, chrome?: string, axe?: (cdp: Cdp, axeSource: string) => Promise<Violation[]>, rm?: (dir: string, o: object) => void}} o
 * @returns {Promise<Audit[]>}
 */
export async function auditAll(o) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE));
  const base = o.base || '';
  const server = pageServer(path.join(o.root, base));
  await new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(undefined)));
  const address = server.address();
  const origin = 'http://127.0.0.1:' + (typeof address === 'object' && address !== null ? address.port : 0);
  const child = spawn(o.chrome || CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let buffer = '';
  const url = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.stderr.on('data', (d) => {
      buffer += d.toString();
      devtoolsUrl(buffer, resolve);
    });
  });
  const sock = new WebSocket(url);
  const pending = new Map();
  let pageLoaded = null;
  let id = 0;
  sock.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    // The one event this driver waits for, named here rather than looked up by the name the
    // browser sent: a map keyed by an incoming name would call whatever that name found.
    if (msg.method === 'Page.loadEventFired' && pageLoaded) {
      const done = pageLoaded;
      pageLoaded = null;
      done();
    }
  });
  const send = (method, params, sessionId) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      sock.send(JSON.stringify({ id: i, method, params, sessionId }));
    });
  await new Promise((resolve) => sock.addEventListener('open', () => resolve(undefined)));
  const axeSource = fs.readFileSync(AXE, 'utf8');
  const results = [];
  try {
    for (const rel of o.pages) {
      const target = await send('Target.createTarget', { url: 'about:blank' });
      const sessionId = (await send('Target.attachToTarget', { targetId: target.result.targetId, flatten: true })).result.sessionId;
      await send('Page.enable', {}, sessionId);
      const loaded = new Promise((resolve) => {
        pageLoaded = () => resolve(undefined);
      });
      const navigate = async () => {
        await send('Page.navigate', { url: origin + '/' + rel }, sessionId);
        await loaded;
      };
      results.push(await auditOne({ rel, base, axe: o.axe || axeInPage, axeSource, ...pageCdp(send, sessionId, navigate) }));
      await send('Target.closeTarget', { targetId: target.result.targetId });
    }
  } finally {
    sock.close();
    child.kill();
    server.close();
    cleanup(dir, o.rm || fs.rmSync);
  }
  return results;
}
/* c8 ignore stop */
