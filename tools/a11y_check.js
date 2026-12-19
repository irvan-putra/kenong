// Accessibility of the approval page, measured in a real browser: axe-core, run in the headless
// Chrome that is already on the machine, over the page as it is served.
//
// Why a browser and not a DOM harness: half of what axe checks is layout. A label that is present
// but clipped, a button with no accessible name, a colour that fails contrast: none of that exists
// in a DOM without a renderer, and a check that cannot see it would pass a page a screen reader
// cannot read.
//
// Run: node tools/a11y_check.js              the built page
//      node tools/a11y_check.js --page x.html one page
// Exit code 1 on a violation, or when no page could be read at all.
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditAll } from './a11y_browser.js';
import { build } from './build_page.js';
import { pagesUnder as walk } from './check_common.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = join('.tools', 'page');
const SKIP = new Set(['node_modules', '.git', '.tools', 'coverage', 'data', 'approve']);

/**
 * One thing to fix: the page, the rule, and what axe says about it.
 * @typedef {object} Finding
 * @property {string} file
 * @property {string} rule
 * @property {string} impact
 * @property {number} nodes
 * @property {string} help
 */

/**
 * Every page the check will audit, in a stable order: the built page and anything else built next
 * to it, but not the image routes or the fixture's data folder.
 * @param {string} dir
 * @returns {string[]}
 */
export function pagesUnder(dir) {
  return walk(dir, { skip: SKIP });
}

/**
 * Run the check. The audit is passed in, so a test can hand it a fixture instead of a browser.
 * @param {{root?: string, pages?: string[], audit?: (pages: string[]) => Promise<any[]>, chrome?: string}} [o]
 * @returns {Promise<{pages: number, findings: Finding[], error: string|null}>}
 */
export async function main(o = {}) {
  const root = o.root ?? ROOT;
  const dir = join(root, BASE);
  if (!o.pages && !fs.existsSync(dir)) {
    await build();
  }
  const pages = o.pages ?? pagesUnder(dir);
  if (pages.length === 0) {
    return { pages: 0, findings: [], error: 'the accessibility check found no page' };
  }
  // The default audit is the browser itself, which a unit test on a machine without one cannot
  // supply; the tests hand in a fake one, and `npm run a11y` runs this path for real.
  /* c8 ignore next */
  const audit = o.audit ?? ((x) => auditAll({ root, pages: x, base: BASE, chrome: o.chrome }));
  const results = await audit(pages);
  const findings = [];
  const errors = [];
  for (const r of results) {
    if (r.error) {
      errors.push(r.file + ': ' + r.error);
      continue;
    }
    for (const v of r.violations) {
      findings.push({ file: r.file, rule: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help });
    }
  }
  if (errors.length > 0) {
    return { pages: results.length, findings, error: errors.join('; ') };
  }
  return { pages: results.length, findings, error: null };
}

/**
 * Print what the check found and set the exit code.
 * @param {{pages: number, findings: Finding[], error: string|null}} r
 * @returns {number}
 */
export function report(r) {
  if (r.error) {
    console.log('accessibility check: ' + r.error);
    return 1;
  }
  for (const f of r.findings) {
    console.log(f.file + ': ' + f.rule + ' (' + f.impact + ') x' + f.nodes + ': ' + f.help);
  }
  console.log(r.findings.length + ' accessibility ' + (r.findings.length === 1 ? 'violation' : 'violations') + ' across ' + r.pages + ' pages');
  return r.findings.length ? 1 : 0;
}

/**
 * The command line as written: `--page <one>` audits one page, nothing audits them all.
 * @param {string[]} argv
 * @param {object} [o]
 * @returns {Promise<number>}
 */
export async function entry(argv, o = {}) {
  const at = argv.indexOf('--page');
  const only = at > -1 ? [argv[at + 1]] : null;
  const code = report(await main(only ? { ...o, pages: only } : o));
  return code;
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await entry(process.argv.slice(2));
}
