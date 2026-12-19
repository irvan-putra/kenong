import { approvePost } from '../src/approval.js';
import { transition } from '../src/queue.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approveBatch, handleReply, parseReply, sendApproval } from '../src/approval.js';
import { createPost } from '../src/post.js';
import { makeEnv } from './helpers.js';

async function drafted(env, scheduledAt = '2026-12-12T19:30') {
  return createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: 'A caption for the queue.', scheduled_at: scheduledAt, image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
}

test('replies are read as one of the answers Kenong expects', () => {
  const table = [
    ['approve', 'approve'],
    ['OK', 'approve'],
    ['yes', 'approve'],
    ['✅', 'approve'],
    ['skip', 'skip'],
    ['cancel', 'skip'],
    ['now', 'now'],
    ['publish now', 'now'],
    ['next', 'next'],
    ['next slot', 'next'],
    ['done', 'done'],
    ['posted', 'done'],
  ];
  for (const [text, action] of table) {
    assert.equal(parseReply(text, 'awaiting_approval').action, action, text);
  }
});

test('a plain reply on a waiting post is the new caption', () => {
  const parsed = parseReply('New caption, shorter this time.', 'awaiting_approval');
  assert.deepEqual(parsed, { action: 'edit', caption: 'New caption, shorter this time.' });
  assert.deepEqual(parseReply('edit: another go', 'awaiting_approval'), { action: 'edit', caption: 'another go' });
  assert.deepEqual(parseReply('caption another go', 'awaiting_approval'), { action: 'edit', caption: 'another go' });
});

test('anything else is unknown and changes nothing', () => {
  for (const [text, state] of [
    ['', 'awaiting_approval'],
    ['   ', 'awaiting_approval'],
    [null, 'awaiting_approval'],
    [42, 'awaiting_approval'],
    ['edit', 'awaiting_approval'],
    ['what time is it', 'posted'],
    ['hello', 'missed'],
  ]) {
    assert.equal(parseReply(text, state).action, 'unknown');
  }
});

test('sending an approval message moves the post and records the approval', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  const { approval, message } = await sendApproval({
    store: env.store,
    config: env.config,
    transport: env.transport,
    post,
    now: env.clock.now(),
  });
  assert.equal(post.state, 'awaiting_approval');
  assert.equal(approval.state, 'pending');
  assert.equal(approval.expires_at, post.scheduled_at);
  assert.equal(approval.channel, 'memory');
  assert.equal(env.transport.sent.length, 1);
  assert.match(message.text, /approval needed/);
  assert.match(message.text, /Sat 12 Dec 2026, 19:30 WIB/);
  assert.match(message.text, /A caption for the queue\./);
  assert.match(message.text, /Reply approve/);
});

test('approving before the slot approves the post', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const result = await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  assert.equal(result.action, 'approve');
  assert.equal(post.state, 'approved');
  assert.equal(env.store.data.approvals[post.approval_id].state, 'approved');
});

test('approving after the slot asks now or next instead of approving', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const later = new Date(post.scheduled_at);
  const result = await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: later,
  });
  assert.equal(result.action, 'late_choice');
  assert.equal(post.state, 'late_choice');
  assert.match(result.message.text, /missed its slot/);
  assert.match(result.message.text, /Reply now to publish it now, or next/);
});

test('replying with a new caption keeps the post and its slot', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const slot = post.scheduled_at;
  const result = await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'Shorter caption.',
    now: env.clock.now(),
  });
  assert.equal(result.action, 'edit');
  assert.equal(post.caption, 'Shorter caption.');
  assert.equal(post.scheduled_at, slot);
  assert.equal(post.state, 'awaiting_approval');
  assert.match(result.message.text, /caption updated/);
});

test('an edit with no caption changes nothing', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const result = await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'edit:   ',
    now: env.clock.now(),
  });
  assert.equal(result.action, 'unknown');
  assert.equal(post.caption, 'A caption for the queue.');
  assert.equal(post.state, 'awaiting_approval');
});

test('a caption over the limit is refused and the post keeps the old one', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  await assert.rejects(
    () =>
      handleReply({
        store: env.store,
        config: env.config,
        transport: env.transport,
        publisher: env.publisher,
        postId: post.id,
        text: 'x'.repeat(2300),
        now: env.clock.now(),
      }),
    /over the 2200/,
  );
  assert.equal(post.caption, 'A caption for the queue.');
});

test('skipping closes the post and its approval', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const result = await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'skip',
    now: env.clock.now(),
  });
  assert.equal(result.action, 'skip');
  assert.equal(post.state, 'skipped');
  assert.equal(env.store.data.approvals[post.approval_id].state, 'skipped');
});

test('a batch approves the posts that are still ahead and explains the rest', async () => {
  const env = await makeEnv();
  const first = await drafted(env, '2026-12-12T19:30');
  const second = await drafted(env, '2026-12-13T19:30');
  const past = await drafted(env, '2026-12-11T19:30');
  for (const post of [first, second, past]) {
    await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  }
  const result = await approveBatch({
    store: env.store,
    config: env.config,
    ids: [first.id, second.id, past.id, 'post-nope'],
    now: env.clock.now(),
  });
  assert.deepEqual(result.approved, [first.id, second.id]);
  assert.equal(result.skipped.length, 2);
  assert.match(result.skipped.map((entry) => entry.reason).join(' '), /slot has already passed/);
  assert.match(result.skipped.map((entry) => entry.reason).join(' '), /no post with id/);
  assert.equal(first.state, 'approved');
  assert.equal(past.state, 'awaiting_approval');
});

test('replying about an unknown post is an error, not a silent no-op', async () => {
  const env = await makeEnv();
  await assert.rejects(
    () =>
      handleReply({
        store: env.store,
        config: env.config,
        transport: env.transport,
        publisher: env.publisher,
        postId: 'post-missing',
        text: 'approve',
        now: env.clock.now(),
      }),
    /no post with id/,
  );
});

test('an approval on a post that is already approved is ignored', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  transition(post, 'approved', { reason: 'approved by reply', now: env.clock.now() });
  const result = await handleReply({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, postId: post.id, text: 'approve', now: env.clock.now() });
  assert.equal(result.action, 'ignored');
  assert.equal(post.state, 'approved');
});

test('a batch explains a post it will not approve because it is already approved', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  transition(post, 'approved', { reason: 'approved by reply', now: env.clock.now() });
  const result = await approveBatch({ store: env.store, ids: [post.id], now: env.clock.now() });
  assert.deepEqual(result.approved, []);
  assert.deepEqual(result.skipped, [{ id: post.id, reason: 'it is approved' }]);
});

test('an edit on a post that is already approved is ignored', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  transition(post, 'approved', { reason: 'approved by reply', now: env.clock.now() });
  const result = await handleReply({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, postId: post.id, text: 'edit: a new caption', now: env.clock.now() });
  assert.equal(result.action, 'ignored');
  assert.notEqual(post.caption, 'a new caption');
});

test('an approval that comes late is recorded as late, on the approval and in the history', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  approvePost({ store: env.store, post, now: env.clock.now(), late: true });
  const approval = env.store.data.approvals[post.approval_id];
  assert.equal(approval.state, 'approved_late');
  assert.equal(post.history.at(-1).reason, 'approved after its slot');
  assert.ok(env.store.eventsFor(post.id).some((event) => event.type === 'approved_late'));
});

test('a reply that is not text is recorded as unrecognised, not as a caption', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  const result = await handleReply({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, postId: post.id, text: null, now: env.clock.now() });
  assert.equal(result.action, 'unknown');
  const recorded = env.store.eventsFor(post.id).find((event) => event.type === 'reply_unrecognised');
  assert.equal(recorded.detail.characters, 0);
});
