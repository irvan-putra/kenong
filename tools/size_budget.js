// Size budget at page level: what a phone actually downloads for the approval page, raw and gzip,
// per file and as a total. A page over its total fails the run; a page in the warn band prints a
// warning and passes, so growth is noticed before it is a breach.
//
// The numbers are Kenong's own: the page is one document with its style and script inline, so its
// total is its own bytes. `--write` measures the built page and writes today's numbers plus the
// headroom. Run: npm run size
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build_page.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the page is built, and where its budget lives. */
export const PAGE_DIR = join(ROOT, '.tools', 'page');
export const CONFIG = join(ROOT, 'tools', 'size_budget.json');

/**
 * The files a page loads besides itself: its scripts and stylesheets, same-directory references
 * only, which is all this page has (and it has none).
 * @param {string} html the page source
 * @returns {string[]} the file names
 */
export function assetsOf(html) {
  const names = [];
  const patterns = [/<script[^>]+src="([^"]+)"/g, /<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      if (!/^[a-z]+:|^\//i.test(match[1])) {
        names.push(match[1]);
      }
    }
  }
  return names;
}

/**
 * @param {string} dir
 * @param {string} name
 * @returns {{raw: number, gzip: number}}
 */
export function sizeOf(dir, name) {
  const body = fs.readFileSync(path.join(dir, name));
  return { raw: body.length, gzip: zlib.gzipSync(body, { level: 9 }).length };
}

/**
 * One page, measured with the files it loads.
 * @param {string} dir
 * @param {string} page
 * @returns {{total: {raw: number, gzip: number}, files: Record<string, {raw: number, gzip: number}>}}
 */
export function measurePage(dir, page) {
  const files = {};
  const html = fs.readFileSync(path.join(dir, page), 'utf8');
  for (const name of [page, ...assetsOf(html)]) {
    files[name] = sizeOf(dir, name);
  }
  const total = Object.values(files).reduce((sum, size) => ({ raw: sum.raw + size.raw, gzip: sum.gzip + size.gzip }), { raw: 0, gzip: 0 });
  return { total, files };
}

/**
 * Every page in a built site, measured.
 * @param {string} dir
 * @returns {Record<string, any>}
 */
export function measure(dir) {
  const pages = {};
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.endsWith('.html')) {
      pages[name] = measurePage(dir, name);
    }
  }
  return pages;
}

/**
 * @param {Record<string, any>} pages
 * @param {any} config
 * @returns {{problems: string[], warnings: string[]}}
 */
export function check(pages, config) {
  const problems = [];
  const warnings = [];
  const warn = config.warn_pct ?? 90;
  for (const [page, measured] of Object.entries(pages)) {
    const budget = config.pages[page];
    if (!budget) {
      problems.push(page + ': no budget (' + measured.total.raw + ' bytes)');
      continue;
    }
    for (const kind of ['raw', 'gzip']) {
      const used = measured.total[kind];
      const allowed = budget.total[kind];
      const share = Math.round((used / allowed) * 100);
      if (used > allowed) {
        problems.push(page + ': ' + kind + ' ' + used + ' is over its budget of ' + allowed);
      } else if (share >= warn) {
        warnings.push(page + ': ' + kind + ' at ' + share + '% of its budget');
      }
    }
  }
  for (const page of Object.keys(config.pages)) {
    if (!(page in pages)) {
      problems.push(page + ': budgeted but not published');
    }
  }
  return { problems, warnings };
}

/**
 * Today's numbers plus the headroom, in the shape the config file holds.
 * @param {Record<string, any>} pages
 * @param {any} config
 * @returns {any}
 */
export function write(pages, config) {
  const out = {};
  for (const [page, measured] of Object.entries(pages)) {
    out[page] = {
      total: {
        raw: Math.ceil((measured.total.raw * (100 + config.headroom_pct)) / 100),
        gzip: Math.ceil((measured.total.gzip * (100 + config.headroom_pct)) / 100),
      },
      files: measured.files,
    };
  }
  return { headroom_pct: config.headroom_pct, warn_pct: config.warn_pct ?? 90, pages: out };
}

/**
 * @param {Record<string, any>} pages
 * @returns {string} what was measured, one line per file and page
 */
export function report(pages) {
  const lines = [];
  for (const [page, measured] of Object.entries(pages)) {
    for (const [name, size] of Object.entries(measured.files)) {
      lines.push('  ' + name + '  raw ' + size.raw + '  gzip ' + size.gzip);
    }
    lines.push(page + '  total raw ' + measured.total.raw + '  gzip ' + measured.total.gzip);
  }
  return lines.join('\n');
}

/**
 * @param {string[]} argv
 * @param {{build?: () => Promise<void>|void, dir?: string, configPath?: string}} [opts]
 * @returns {Promise<number>} 0 when every page is inside its budget
 */
export async function main(argv, opts = {}) {
  const o = { build: () => build(), dir: PAGE_DIR, configPath: CONFIG, ...opts };
  await o.build();
  const pages = measure(o.dir);
  const config = JSON.parse(fs.readFileSync(o.configPath, 'utf8'));
  console.log(report(pages));
  if (argv.includes('--write')) {
    fs.writeFileSync(o.configPath, JSON.stringify(write(pages, config), null, 2) + '\n');
    console.log('size budget: wrote ' + Object.keys(pages).length + ' page(s)');
    return 0;
  }
  const { problems, warnings } = check(pages, config);
  for (const w of warnings) {
    console.log('warning: ' + w);
  }
  for (const p of problems) {
    console.log(p);
  }
  console.log(problems.length + ' size budget breaches, ' + warnings.length + ' warning(s)');
  return problems.length ? 1 : 0;
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2));
}
