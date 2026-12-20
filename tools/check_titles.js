// Every page needs a title: a tab, a bookmark and a screen reader's page list all show it, and a
// page without one shows its URL instead. Run: npm run titles
import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pagesUnder as walk } from './check_common.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TITLE = /<title>\s*([\s\S]*?)\s*<\/title>/i;

/**
 * The page's title text, or null when it has none.
 * @param {string} html the page source
 * @returns {string|null}
 */
export function titleOf(html) {
  const found = TITLE.exec(html);
  return found ? found[1].trim() : null;
}

/**
 * Every HTML file under a directory, as paths relative to it.
 * @param {string} dir
 * @returns {string[]}
 */
export function pagesUnder(dir) {
  return walk(dir);
}

/**
 * The pages that have no title, or an empty one.
 * @param {string} dir
 * @returns {string[]} the pages, relative to dir
 */
export function missingTitles(dir) {
  return pagesUnder(dir).filter((page) => !titleOf(fs.readFileSync(resolve(dir, page), 'utf8')));
}

/**
 * @param {string[]} argv
 * @param {{dir?: string, defaultDir?: string}} [opts]
 * @returns {number} 0 when every page has a title
 */
export function main(argv = [], opts = {}) {
  // The built page is the default directory; it can be named outright so a test does not depend
  // on `npm run build:page` having run first.
  const dir = opts.dir ?? argv[0] ?? opts.defaultDir ?? join(ROOT, '.tools', 'page');
  const pages = pagesUnder(dir);
  if (pages.length === 0) {
    console.log('titles: no page to check in ' + dir + ', build it first (npm run build:page)');
    return 1;
  }
  const bad = missingTitles(dir);
  for (const name of bad) {
    console.log(name + ': no <title>');
  }
  console.log(pages.length + ' page(s) checked, ' + bad.length + ' without a title');
  return bad.length ? 1 : 0;
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
