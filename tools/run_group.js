// Runs one group of checks, or every group, in the order tools/check_groups.json lists them.
// Each step is an npm script, so the command and the tool versions come from the same
// package.json the CI job installs. The list lives in one place so the local command and the CI
// jobs cannot drift apart: CI runs one group per job, and `npm run check` runs them all, in the
// same order, from the same file.
//   node tools/run_group.js all     every group, in order (what npm run check runs)
//   node tools/run_group.js js      one group
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the group list lives. */
export const CONFIG = join(ROOT, 'tools', 'check_groups.json');

/**
 * @typedef {{groups: Record<string, string[]>}} Config
 */

/**
 * @returns {Config} the group list
 */
export function config() {
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
}

/**
 * The steps to run for a group name, or every step for "all".
 * @param {Config} cfg
 * @param {string} name
 * @returns {string[]}
 */
export function stepsFor(cfg, name) {
  if (name === 'all') {
    return Object.values(cfg.groups).flat();
  }
  const steps = cfg.groups[name];
  if (!steps) {
    throw new Error('run_group: no group named ' + name + '. Groups: all, ' + Object.keys(cfg.groups).join(', '));
  }
  return steps;
}

/**
 * @param {string} name
 * @param {{cfg?: Config, run?: (step: string) => number}} [opts]
 * @returns {number} 0 when every step passed, the failing step's exit code otherwise
 */
export function main(name, opts = {}) {
  const o = {
    cfg: config(),
    run: (step) => (spawnSync('npm', ['run', '--silent', step], { stdio: 'inherit', cwd: ROOT }).status === 0 ? 0 : 1),
    ...opts,
  };
  for (const step of stepsFor(o.cfg, name)) {
    console.log('== ' + step);
    const code = o.run(step);
    if (code !== 0) {
      return code;
    }
  }
  console.log('all checks passed');
  return 0;
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv[2] || 'all');
}
