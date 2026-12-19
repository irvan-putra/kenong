// Links that point nowhere: the page's own routes and images, and the relative links in the
// Markdown next to the code. External hosts are counted and left alone, the same rule the rest of
// this repository keeps: no check contacts somebody else's site.
//
// A run that checked nothing is a failure, not a pass: a page whose links are all external would
// otherwise report success having looked at nothing.
//
// Run: node tools/check_links.js
import fs from 'node:fs';
import path from 'node:path';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGE_KEY } from './build_page.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_DIR = join(ROOT, '.tools', 'page');
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const ATTRIBUTE = /\b(?:href|src)="([^"]*)"/g;
const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/**
 * The link targets in one HTML document.
 * @param {string} html
 * @returns {string[]}
 */
export function linksInHtml(html) {
  return [...html.matchAll(ATTRIBUTE)].map((match) => match[1]);
}

/**
 * The link targets in one Markdown document, with fenced code left out.
 * @param {string} text
 * @returns {string[]}
 */
export function linksInMarkdown(text) {
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      continue;
    }
    for (const match of line.matchAll(MARKDOWN_LINK)) {
      out.push(match[1]);
    }
  }
  return out;
}

/**
 * A heading's anchor, the way GitHub writes it: lower case, punctuation dropped, spaces to dashes.
 * @param {string} heading
 * @returns {string}
 */
export function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9 -]/g, '')
    .trim()
    .replace(/ +/g, '-');
}

/**
 * The anchors a Markdown document defines.
 * @param {string} text
 * @returns {Set<string>}
 */
export function headings(text) {
  const out = new Set();
  let fenced = false;
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    const match = fenced ? null : /^#{1,6}\s+(.*)$/.exec(line);
    if (match) {
      out.add(slug(match[1]));
    }
  }
  return out;
}

/**
 * The ids a page defines, which its `#anchor` links resolve against.
 * @param {string} html
 * @returns {Set<string>}
 */
export function ids(html) {
  return new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
}

/**
 * The routes the page may link to, as regular expressions, and the file each one must resolve to.
 * The page is served at /approve/<key>/, and its images at /approve/<key>/image/<name>.
 * @param {string} dir the built page's directory
 * @param {string} key the page key the fixture was built with
 * @returns {{pattern: RegExp, file: (name: string) => string}[]} one entry per route
 */
export function routes(dir, key) {
  return [
    { pattern: /^\/approve\/([^/]+)\/$/, file: () => join(dir, 'index.html') },
    { pattern: /^\/approve\/([^/]+)\/image\/([0-9a-f]{64}\.(?:jpg|png))$/, file: (name) => join(dir, 'approve', key, 'image', name) },
  ];
}

/**
 * One link target, judged: where it points and what it resolves to.
 * @param {{target: string, from: string, dir: string, key: string, ids?: Set<string>, headings?: Set<string>}} o
 * @returns {{ok: boolean, external?: boolean, why?: string}}
 */
export function judge(o) {
  const target = o.target.trim();
  if (target === '' || target.startsWith('#')) {
    const anchor = target.slice(1);
    if (anchor === '') {
      return { ok: false, why: 'an empty anchor' };
    }
    if (o.headings) {
      return o.headings.has(anchor) ? { ok: true } : { ok: false, why: 'no heading with that anchor' };
    }
    const known = o.ids ?? new Set();
    return known.has(anchor) ? { ok: true } : { ok: false, why: 'no element with that id' };
  }
  if (EXTERNAL.test(target)) {
    return { ok: true, external: true };
  }
  const [withoutFragment, fragment] = target.split('#');
  if (target.startsWith('/')) {
    for (const route of routes(o.dir, o.key)) {
      const match = route.pattern.exec(withoutFragment);
      if (match) {
        const file = route.file(match[2]);
        if (!fs.existsSync(file)) {
          return { ok: false, why: 'the route resolves to a file that is not there: ' + path.relative(o.dir, file) };
        }
        return fragment && !ids(fs.readFileSync(file, 'utf8')).has(fragment) ? { ok: false, why: 'no element with that id on the page it points at' } : { ok: true };
      }
    }
    return { ok: false, why: 'not a route the server serves' };
  }
  const file = path.resolve(path.dirname(o.from), withoutFragment);
  if (!fs.existsSync(file)) {
    return { ok: false, why: 'no such file: ' + path.relative(ROOT, file) };
  }
  if (fragment && file.endsWith('.md') && !headings(fs.readFileSync(file, 'utf8')).has(fragment)) {
    return { ok: false, why: 'no heading with that anchor in ' + path.relative(ROOT, file) };
  }
  return { ok: true };
}

/**
 * Every link in the repository's pages and Markdown, judged.
 * @param {{dir?: string, key?: string, markdown?: string[]}} [o]
 * @returns {{checked: number, external: number, findings: string[]}}
 */
export function check(o = {}) {
  const dir = o.dir ?? PAGE_DIR;
  const key = o.key ?? PAGE_KEY;
  const findings = [];
  let checked = 0;
  let external = 0;
  const pages = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.html')) : [];
  for (const name of pages) {
    const file = join(dir, name);
    const html = fs.readFileSync(file, 'utf8');
    const known = ids(html);
    for (const target of linksInHtml(html)) {
      const verdict = judge({ target, from: file, dir, key, ids: known });
      if (!verdict.ok) {
        findings.push(name + ': ' + target + ' (' + verdict.why + ')');
      } else if (verdict.external) {
        external++;
      } else {
        checked++;
      }
    }
  }
  const markdown = o.markdown ?? markdownFiles();
  for (const file of markdown) {
    const text = fs.readFileSync(file, 'utf8');
    const anchors = headings(text);
    for (const target of linksInMarkdown(text)) {
      const verdict = judge({ target, from: file, dir, key, headings: anchors });
      if (!verdict.ok) {
        findings.push(path.relative(ROOT, file) + ': ' + target + ' (' + verdict.why + ')');
      } else if (verdict.external) {
        external++;
      } else {
        checked++;
      }
    }
  }
  return { checked, external, findings };
}

/**
 * The Markdown files the check reads: the README and everything under docs/.
 * @returns {string[]}
 */
export function markdownFiles() {
  const out = [join(ROOT, 'README.md')];
  const docs = join(ROOT, 'docs');
  if (fs.existsSync(docs)) {
    for (const name of fs.readdirSync(docs).sort()) {
      if (name.endsWith('.md')) {
        out.push(join(docs, name));
      }
    }
  }
  return out.filter((file) => fs.existsSync(file));
}

/**
 * @param {{dir?: string, key?: string, markdown?: string[]}} [o]
 * @returns {number} 0 when every link resolves and at least one was checked
 */
export function main(o = {}) {
  const { checked, external, findings } = check(o);
  for (const finding of findings) {
    console.log(finding);
  }
  if (findings.length > 0) {
    console.log(findings.length + ' broken link(s)');
    return 1;
  }
  if (checked === 0) {
    console.log('links: the check looked at nothing. ' + external + ' external link(s), 0 checked: a check that checks nothing is an error here');
    return 1;
  }
  console.log('ok   ' + checked + ' link(s) checked, ' + external + ' external left alone, none broken');
  return 0;
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main();
}
