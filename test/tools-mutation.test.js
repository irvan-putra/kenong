// The mutation check: an entry that no longer applies, a fault nothing caught, and a fault caught.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { apply, entry, lineOf, listMode, main, mutants, plant, report, runGroup } from '../tools/mutation_check.js';

const MUTANT = { file: 'src/one.js', find: 'let a = 1;', replace: 'let a = 2;', group: 'some test', why: 'because' };

async function root(files, list = [MUTANT]) {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-mutation-'));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), body);
  }
  await mkdir(join(dir, 'tools'), { recursive: true });
  await writeFile(join(dir, 'tools', 'mutants.json'), JSON.stringify({ mutants: list }));
  return dir;
}

test('the mutation check plants a fault only where the text is there exactly once', () => {
  assert.deepEqual(apply('let a = 1;\n', MUTANT), { ok: true, text: 'let a = 2;\n' });
  assert.deepEqual(apply('let b = 1;\n', MUTANT), { ok: false, why: 'its text is not in the file' });
  assert.deepEqual(apply('let a = 1;\nlet a = 1;\n', MUTANT), { ok: false, why: 'its text is in the file more than once' });
});

test('mutation check refuses an entry whose text appears twice', () => {
  const verdict = apply('let a = 1;\nlet a = 1;\n', MUTANT);
  assert.equal(verdict.ok, false);
  assert.match(verdict.why, /more than once/);
});

test('the mutation check points a fault at the line it lands on', () => {
  assert.equal(lineOf('a\nb\nlet a = 1;', 'let a = 1;'), 3);
  assert.equal(lineOf('nothing', 'let a = 1;'), 0);
});

test('a planted fault whose tests pass is a survivor, and the source comes back', () => {
  const written = [];
  let source = 'let a = 1;\n';
  const survivor = plant(MUTANT, {
    root: '/repo',
    read: () => source,
    write: (file, text) => {
      written.push({ file, text });
      source = text;
    },
    runCheck: () => 0,
  });
  assert.equal(survivor.killed, false);
  assert.equal(survivor.stale, false);
  assert.equal(survivor.why, 'its tests passed against the planted fault');
  assert.equal(written.length, 2);
  assert.equal(written[0].text, 'let a = 2;\n');
  assert.equal(written[1].text, 'let a = 1;\n');
  assert.equal(survivor.file, 'src/one.js');
  assert.equal(survivor.line, 1);
});

test('a planted fault whose tests fail is caught', () => {
  const caught = plant(MUTANT, { root: '/repo', read: () => 'let a = 1;\n', write: () => {}, runCheck: () => 1 });
  assert.deepEqual(caught, { file: 'src/one.js', line: 1, killed: true, stale: false, why: '' });
});

test('an entry that no longer applies is a finding, not a pass', () => {
  const stale = plant(MUTANT, { root: '/repo', read: () => 'let b = 1;\n', write: () => {}, runCheck: () => 1 });
  assert.equal(stale.stale, true);
  assert.equal(stale.killed, false);
});

test('the mutation check reads its list and runs every entry', async () => {
  const dir = await root({ 'src/one.js': 'let a = 1;\n' });
  assert.equal(mutants(dir).length, 1);
  const result = main({ root: dir, runCheck: () => 0 });
  assert.equal(result.count, 1);
  assert.deepEqual(result.findings, [{ file: 'src/one.js', line: 1, why: 'its tests passed against the planted fault' }]);
  assert.equal(result.error, null);
});

test('the mutation check says so when there is no fault to plant', async () => {
  const dir = await root({ 'src/one.js': 'let a = 1;\n' }, []);
  const result = main({ root: dir, runCheck: () => 1 });
  assert.deepEqual(result, { count: 0, findings: [], error: 'the mutation check found no fault to plant' });
});

test('the mutation check names an entry that no longer applies', async () => {
  const dir = await root({ 'src/one.js': 'let b = 1;\n' });
  const result = main({ root: dir, runCheck: () => 1 });
  assert.match(result.findings[0].why, /^the entry no longer applies: its text is not in the file$/);
});

test('the mutation report counts what was caught', () => {
  assert.equal(report({ count: 3, findings: [{ file: 'a.js', line: 2, why: 'nothing caught it' }], error: null }), 1);
  assert.equal(report({ count: 3, findings: [], error: null }), 0);
  assert.equal(report({ count: 0, findings: [], error: 'no fault' }), 1);
});

test('the mutation check lists its entries and flags the stale ones', async () => {
  const good = await root({ 'src/one.js': 'let a = 1;\n' });
  assert.equal(listMode({ root: good }), 0);
  const stale = await root({ 'src/one.js': 'let b = 1;\n' });
  assert.equal(listMode({ root: stale }), 1);
});

test('the mutation check runs its list when asked, and lists it with --list', async () => {
  const dir = await root({ 'src/one.js': 'let a = 1;\n' });
  assert.equal(entry(['--list'], { root: dir }), 0);
  assert.equal(entry([], { root: dir, runCheck: () => 1 }), 0);
});

test('the mutation check runs only the tests an entry names, and a failing one is a catch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-mutation-'));
  await mkdir(join(dir, 'test'), { recursive: true });
  await writeFile(
    join(dir, 'test', 'one.test.js'),
    "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n\ntest('the one that passes', () => {\n  assert.equal(1, 1);\n});\n\ntest('the one that fails', () => {\n  assert.equal(1, 2);\n});\n",
  );
  assert.equal(runGroup(dir, 'the one that passes'), 0);
  assert.notEqual(runGroup(dir, 'the one that fails'), 0);
});

test('the mutation check uses the repository it is in when no root is handed in', async () => {
  assert.equal(listMode({}), 0);
  const empty = main({ root: undefined, list: [] });
  assert.equal(empty.error, 'the mutation check found no fault to plant');
});

test('the mutation check runs the real test runner when it is not handed one', async () => {
  const dir = await root({ 'src/one.js': 'let a = 1;\n' });
  await mkdir(join(dir, 'test'), { recursive: true });
  await writeFile(join(dir, 'test', 'one.test.js'), "import { test } from 'node:test';\n\ntest('a test that passes', () => {});\n");
  const result = main({ root: dir });
  assert.equal(result.count, 1);
  assert.match(result.findings[0].why, /its tests passed against the planted fault/);
});
