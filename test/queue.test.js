import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canTransition, isFinished, STATES, transition } from '../src/queue.js';

function post(state = 'drafted') {
  return { id: 'post-1', state, history: [], updated_at: '2026-12-12T03:00:00.000Z' };
}

const now = new Date('2026-12-12T03:00:00.000Z');

test('the states are the seven the design names', () => {
  assert.deepEqual(STATES, ['drafted', 'awaiting_approval', 'approved', 'late_choice', 'posted', 'missed', 'skipped']);
});

test('a post moves forward through the queue', () => {
  const draft = post();
  transition(draft, 'awaiting_approval', { reason: 'sent', now });
  transition(draft, 'approved', { reason: 'approved', now });
  transition(draft, 'posted', { reason: 'published', now });
  assert.equal(draft.state, 'posted');
  assert.equal(draft.history.length, 3);
  assert.equal(draft.history[0].from, 'drafted');
  assert.equal(draft.history[2].to, 'posted');
  assert.ok(isFinished(draft));
});

test('a post cannot skip the gate', () => {
  const draft = post();
  assert.throws(() => transition(draft, 'posted', { reason: 'sneaky', now }), /cannot go from drafted to posted/);
  assert.equal(canTransition('awaiting_approval', 'posted'), false);
  assert.equal(canTransition('approved', 'posted'), true);
});

test('a missed post can still be published late or re-approved', () => {
  const late = post('missed');
  transition(late, 'late_choice', { reason: 'approved late', now });
  transition(late, 'posted', { reason: 'published now', now });
  assert.equal(late.state, 'posted');
  const moved = post('missed');
  transition(moved, 'awaiting_approval', { reason: 'moved to the next slot', now });
  assert.equal(canTransition('missed', 'posted'), true);
});

test('finished posts stay finished', () => {
  for (const state of ['posted', 'skipped']) {
    assert.throws(() => transition(post(state), 'approved', { reason: 'nope', now }), /cannot go from/);
  }
});

test('an unknown state is refused', () => {
  assert.throws(() => transition(post(), 'published', { reason: 'typo', now }), /is not a Kenong state/);
});

test('moving a post to the state it is already in changes nothing', () => {
  const draft = post();
  transition(draft, 'drafted', { reason: 'noop', now });
  assert.equal(draft.history.length, 0);
});

test('a state nobody knows has no moves at all', () => {
  assert.equal(canTransition('limbo', 'posted'), false);
});

test('a finished post is posted or skipped, and nothing else is finished', () => {
  assert.equal(isFinished({ state: 'skipped' }), true);
  assert.equal(isFinished({ state: 'approved' }), false);
});
