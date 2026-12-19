// One list of checks, run in order, the same way locally and in CI.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main, stepsFor } from '../tools/run_group.js';

const CFG = { groups: { js: ['lint', 'types'], page: ['build', 'a11y'] } };

test('the check list runs every group in order for all', () => {
  assert.deepEqual(stepsFor(CFG, 'all'), ['lint', 'types', 'build', 'a11y']);
  assert.deepEqual(stepsFor(CFG, 'js'), ['lint', 'types']);
});

test('an unknown group names the ones there are', () => {
  assert.throws(() => stepsFor(CFG, 'nope'), /no group named nope\. Groups: all, js, page/);
});

test('the check list stops at the first failing step', () => {
  const ran = [];
  const code = main('js', {
    cfg: CFG,
    run: (step) => {
      ran.push(step);
      return step === 'types' ? 2 : 0;
    },
  });
  assert.equal(code, 2);
  assert.deepEqual(ran, ['lint', 'types']);
});

test('the check list reports success when every step passes', () => {
  const ran = [];
  assert.equal(
    main('page', {
      cfg: CFG,
      run: (step) => {
        ran.push(step);
        return 0;
      },
    }),
    0,
  );
  assert.deepEqual(ran, ['build', 'a11y']);
});

test('the check list runs the real npm scripts when it is not handed a runner', () => {
  assert.equal(main('page', { cfg: { groups: { page: ['titles'] } } }), 0);
});

test('the check list reports a failing npm script as a failure', () => {
  assert.equal(main('page', { cfg: { groups: { page: ['no-such-script'] } } }), 1);
});
