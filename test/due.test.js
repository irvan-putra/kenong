import { transition } from '../src/queue.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleReply, sendApproval } from '../src/approval.js';
import { dueSummary } from '../src/due.js';
import { createPost } from '../src/post.js';
import { tick } from '../src/scheduler.js';
import { parseWib } from '../src/time.js';
import { makeEnv } from './helpers.js';

async function draft(env, caption, scheduledAt) {
  return createPost(env.store, env.config, { account: 'buildclub.indo', caption, scheduled_at: scheduledAt, image_path: env.imagePath }, { now: env.clock.now(), dataDir: env.dataDir });
}

test('an empty queue is honestly empty', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const summary = dueSummary({ store: env.store, config: env.config, now: env.clock.now() });
  assert.equal(summary.count, 0);
  assert.equal(summary.nothing_due, true);
  assert.deepEqual(summary.needs_attention, []);
  assert.equal(summary.next_slot_wib, 'Sat 12 Dec 2026, 19:30 WIB');
  assert.equal(summary.timezone, 'Asia/Jakarta');
  assert.deepEqual(summary.slots, ['19:30']);
  assert.equal(summary.page_path, null);
  assert.equal(summary.page_url, null);
});

test('each state that needs him is named with its slot and how long it has waited', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const waiting = await draft(env, 'Waiting for approval.', '2026-12-12T19:30');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post: waiting, now: env.clock.now() });
  const missed = await draft(env, 'Missed its slot.', '2026-12-11T19:30');
  const approved = await draft(env, 'Approved and waiting.', '2026-12-13T19:30');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post: approved, now: env.clock.now() });
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: approved.id,
    text: 'approve',
    now: env.clock.now(),
  });
  await tick({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, now: env.clock.now() });
  assert.equal(missed.state, 'missed');

  const summary = dueSummary({
    store: env.store,
    config: env.config,
    pagePath: '/approve/abc/',
    pageUrl: 'https://kenong.example/approve/abc/',
    now: env.clock.now(),
  });
  assert.equal(summary.count, 2);
  assert.equal(summary.nothing_due, false);
  const kinds = summary.needs_attention.map((item) => item.kind);
  assert.deepEqual(kinds, ['missed_waiting', 'approval_waiting']);
  const [missedItem, waitingItem] = summary.needs_attention;
  assert.equal(missedItem.post_id, missed.id);
  assert.equal(missedItem.overdue, true);
  assert.ok(missedItem.minutes_until_slot < 0);
  assert.equal(missedItem.slot_wib, 'Fri 11 Dec 2026, 19:30 WIB');
  assert.equal(waitingItem.overdue, false);
  assert.ok(waitingItem.minutes_until_slot > 0);
  assert.equal(waitingItem.waiting_since, env.clock.now().toISOString());
  assert.equal(summary.page_path, '/approve/abc/');
  assert.equal(summary.page_url, 'https://kenong.example/approve/abc/');
});

test('a post it delivered as a reminder counts until he marks it posted', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const post = await draft(env, 'Post it by hand.', '2026-12-12T19:30');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  const atSlot = parseWib('2026-12-12T19:30');
  await tick({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, now: atSlot });
  let summary = dueSummary({ store: env.store, config: env.config, now: atSlot });
  assert.equal(summary.count, 1);
  assert.equal(summary.needs_attention[0].kind, 'post_by_hand');
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'done',
    now: atSlot,
  });
  summary = dueSummary({ store: env.store, config: env.config, now: atSlot });
  assert.equal(summary.count, 0);
  assert.equal(summary.nothing_due, true);
});

test('skipped posts are not something to nudge about', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const dropped = await draft(env, 'Dropped.', '2026-12-13T19:30');
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: dropped.id,
    text: 'skip',
    now: env.clock.now(),
  });
  const summary = dueSummary({ store: env.store, config: env.config, now: env.clock.now() });
  assert.equal(summary.count, 0);
});

test('a post approved after its slot is named as waiting for now or next', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const post = await draft(env, 'Approved late.', '2026-12-12T19:30');
  transition(post, 'approved', { reason: 'approved', now: env.clock.now() });
  transition(post, 'late_choice', { reason: 'approved after its slot', now: env.clock.now() });
  const summary = dueSummary({ store: env.store, config: env.config, now: env.clock.now() });
  assert.equal(summary.count, 1);
  assert.equal(summary.needs_attention[0].kind, 'late_choice_waiting');
});

test('a post whose approval never recorded a send falls back to its own last move', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const post = await draft(env, 'Waiting without a sent_at.', '2026-12-12T19:30');
  post.state = 'awaiting_approval';
  post.approval_id = 'approval-without-a-send';
  env.store.data.approvals['approval-without-a-send'] = { id: 'approval-without-a-send', post_id: post.id, state: 'pending' };
  const summary = dueSummary({ store: env.store, config: env.config, now: env.clock.now() });
  assert.equal(summary.count, 1);
  assert.equal(summary.needs_attention[0].waiting_since, post.history.at(-1).at);
});

test('a post with no history at all falls back to when it was last updated', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const post = await draft(env, 'No history.', '2026-12-12T19:30');
  post.state = 'awaiting_approval';
  post.history = [];
  const summary = dueSummary({ store: env.store, config: env.config, now: env.clock.now() });
  assert.equal(summary.needs_attention[0].waiting_since, post.updated_at);
});
