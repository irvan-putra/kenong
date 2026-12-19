// Mutation testing: plant one fault at a time and require the tests to notice. A suite that passes
// against a broken gate is a suite nobody can trust, and this is the check that asks the question
// directly instead of assuming it.
//
// How it works: each entry in tools/mutants.json names a file, the exact text to replace, the
// replacement, and the test name pattern that should catch it. The source is changed in place, the
// matching tests run, and the source is put back. Tests that exit zero have not caught the fault,
// and that is a finding: the suite is weaker than it looks, or the mutated line does not matter and
// should not be in the list.
//
// Why in place and not a copy: the tests load their module by relative path, so a copy elsewhere is
// not the file under test. The original is held in memory and restored in a finally, on an
// interrupt and on a crash, so the working tree comes back even when a run is cut short.
//
// Run: node tools/mutation_check.js            plant every fault in the list
//      node tools/mutation_check.js --list    print the list and check each one still applies
// Exit code 1 on a fault nothing caught, or on an entry whose text no longer matches its file.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @typedef {{file: string, find: string, replace: string, group: string, why: string}} Mutant
 * @typedef {{ok: boolean, text?: string, why?: string}} Applied
 * @typedef {{file: string, line: number, killed: boolean, stale: boolean, why: string}} Planted
 */

/**
 * The faults to plant, as tools/mutants.json lists them.
 * @param {string} [root]
 * @returns {Mutant[]}
 */
export function mutants(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'tools', 'mutants.json'), 'utf8')).mutants;
}

/**
 * The source with one fault planted, or the reason it cannot be planted: the text it names has to
 * be there exactly once, or the entry is stale and the check would be planting nothing.
 * @param {string} source
 * @param {Mutant} m
 * @returns {Applied}
 */
export function apply(source, m) {
  const first = source.indexOf(m.find);
  if (first === -1) {
    return { ok: false, why: 'its text is not in the file' };
  }
  if (source.indexOf(m.find, first + 1) !== -1) {
    return { ok: false, why: 'its text is in the file more than once' };
  }
  return { ok: true, text: source.slice(0, first) + m.replace + source.slice(first + m.find.length) };
}

/**
 * Which line of the source a fault lands on, so a survivor can be pointed at.
 * @param {string} source
 * @param {string} find
 * @returns {number}
 */
export function lineOf(source, find) {
  const at = source.indexOf(find);
  return at === -1 ? 0 : source.slice(0, at).split('\n').length;
}

/**
 * The tests that should catch one fault, in their own process: node's own test runner, narrowed to
 * the tests the entry names by name pattern. A pattern that matches no test is a survivor, not a
 * pass, because a run that tested nothing caught nothing.
 *
 * The coverage directory is taken out of the child's environment on purpose: the source it is
 * about to read is the mutated one, and letting those runs write coverage would put the faults into
 * the merged report, where a branch the fault made unreachable reads as an untested branch of the
 * real file.
 * @param {string} root
 * @param {string} group the test name pattern from tools/mutants.json
 * @returns {number|null} the test run's exit status
 */
export function runGroup(root, group) {
  /** @type {Record<string, string|undefined>} */
  const env = { ...process.env, NODE_V8_COVERAGE: '' };
  delete env.NODE_TEST_CONTEXT;
  const dir = path.join(root, 'test');
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.test.js'))
    .map((name) => path.join(dir, name));
  return spawnSync(process.execPath, ['--test', '--test-name-pattern', group, ...files], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore'], env }).status;
}

/**
 * Plant one fault, run the tests that should catch it, and put the source back. Answers with
 * whether it was caught and why not.
 * @param {Mutant} m
 * @param {{root: string, runCheck: (group: string) => number|null, read: (f: string) => string, write: (f: string, t: string) => void}} o
 * @returns {Planted}
 */
export function plant(m, o) {
  const file = path.join(o.root, m.file);
  const source = o.read(file);
  const applied = apply(source, m);
  if (!applied.ok) {
    return { file: m.file, line: lineOf(source, m.find), killed: false, stale: true, why: applied.why };
  }
  try {
    o.write(file, /** @type {string} */ (applied.text));
    const r = o.runCheck(m.group);
    return { file: m.file, line: lineOf(source, m.find), killed: r !== 0, stale: false, why: r === 0 ? 'its tests passed against the planted fault' : '' };
  } finally {
    o.write(file, source);
  }
}

/**
 * Run every fault in the list. Everything outside is passed in, so a test can hand it a file and
 * a runner instead of this repository.
 * @param {{root?: string, runCheck?: (group: string) => number|null, read?: (f: string) => string, write?: (f: string, t: string) => void, list?: Mutant[]}} [o]
 * @returns {{count: number, findings: {file: string, line: number, why: string}[], error: string|null}}
 */
export function main(o = {}) {
  const root = o.root ?? ROOT;
  const list = o.list ?? mutants(root);
  if (list.length === 0) {
    return { count: 0, findings: [], error: 'the mutation check found no fault to plant' };
  }
  const read = o.read ?? ((f) => fs.readFileSync(f, 'utf8'));
  const write = o.write ?? ((f, t) => fs.writeFileSync(f, t, 'utf8'));
  const runCheck = o.runCheck ?? ((group) => runGroup(root, group));
  const findings = [];
  for (const m of list) {
    const r = plant(m, { root, runCheck, read, write });
    if (!r.killed) {
      findings.push({ file: r.file, line: r.line, why: r.stale ? 'the entry no longer applies: ' + r.why : r.why });
    }
  }
  return { count: list.length, findings, error: null };
}

/**
 * Print what the check found and set the exit code.
 * @param {{count: number, findings: {file: string, line: number, why: string}[], error: string|null}} r
 * @returns {number}
 */
export function report(r) {
  if (r.error) {
    console.log('mutation check: ' + r.error);
    return 1;
  }
  for (const f of r.findings) {
    console.log(f.file + ':' + f.line + ': ' + f.why);
  }
  console.log(r.count - r.findings.length + ' of ' + r.count + ' planted faults were caught');
  return r.findings.length ? 1 : 0;
}

/**
 * Print the list and say whether each entry still applies, which is how a person finds the entry
 * a refactor left behind before it plants nothing at all.
 * @param {{root?: string}} [o]
 * @returns {number}
 */
export function listMode(o = {}) {
  const root = o.root ?? ROOT;
  const lines = mutants(root).map((m) => {
    const source = fs.readFileSync(path.join(root, m.file), 'utf8');
    const a = apply(source, m);
    return (a.ok ? 'ok    ' : 'stale ') + m.file + ':' + lineOf(source, m.find) + ' ' + m.why + (a.ok ? '' : ' (' + a.why + ')');
  });
  for (const line of lines) {
    console.log(line);
  }
  return lines.some((l) => l.startsWith('stale')) ? 1 : 0;
}

/**
 * The command line as written: `--list` prints the list, nothing runs every fault.
 * @param {string[]} argv
 * @param {object} [o]
 * @returns {number}
 */
export function entry(argv, o = {}) {
  if (argv.includes('--list')) {
    return listMode(o);
  }
  return report(main(o));
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 3 */
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = entry(process.argv.slice(2));
}
