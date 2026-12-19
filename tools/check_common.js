// The one piece two checks share: the walk that lists the pages a check reads. Written once so the
// checks that read a built site agree on what a page is and on the order they are read in.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Every HTML file under a root, as paths relative to it, in a stable order.
 * @param {string} root the directory to walk
 * @param {{skip?: Set<string>}} [o] directory names to leave out
 * @returns {string[]} the pages, relative to the root
 */
export function pagesUnder(root, o = {}) {
  const skip = o.skip ?? new Set();
  const out = [];
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const next = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) {
          visit(path.join(dir, entry.name), next);
        }
      } else if (entry.name.endsWith('.html')) {
        out.push(next);
      }
    }
  };
  if (fs.existsSync(root)) {
    visit(root, '');
  }
  return out;
}
