import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { handleReply, sendApproval } from '../src/approval.js';
import { createPost } from '../src/post.js';
import { startLoop, submitAt, tick } from '../src/scheduler.js';
import { toWibStamp } from '../src/time.js';
import { makeEnv } from './helpers.js';

// The clock starts at 10:00 WIB on Saturday 12 December 2026 and only moves when
// a test moves it.
async function drafted(env, scheduledAt = '2026-12-12T19:30', caption = 'A caption for the queue.') {
  return createPost(env.store, env.config, { account: 'buildclub.indo', caption, scheduled_at: scheduledAt, image_path: env.imagePath }, { now: env.clock.now(), dataDir: env.dataDir });
}

function runTick(env) {
  return tick({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    now: env.clock.now(),
  });
}

test('a draft is put in front of him only once its lead time arrives', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  assert.equal(submitAt(post, env.config).toISOString(), '2026-12-12T11:30:00.000Z');
  assert.deepEqual(await runTick(env), []);
  assert.equal(post.state, 'drafted');
  env.clock.set('2026-12-12T11:30:00.000Z');
  const actions = await runTick(env);
  assert.deepEqual(
    actions.map((action) => action.type),
    ['approval_sent'],
  );
  assert.equal(post.state, 'awaiting_approval');
  assert.equal(env.transport.sent.length, 1);
});

test('a draft scheduled days out waits its turn', async () => {
  const env = await makeEnv();
  const post = await drafted(env, '2026-12-16T19:30');
  await runTick(env);
  assert.equal(post.state, 'drafted');
  env.clock.set('2026-12-16T11:30:00.000Z');
  await runTick(env);
  assert.equal(post.state, 'awaiting_approval');
});

test('ticking twice in the same minute sends one message', async () => {
  const env = await makeEnv();
  await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  await runTick(env);
  assert.equal(env.transport.sent.length, 1);
});

test('an unapproved draft at its slot posts nothing and becomes a reminder', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  env.clock.set('2026-12-12T12:30:00.000Z');
  const actions = await runTick(env);
  assert.deepEqual(
    actions.map((action) => action.type),
    ['missed'],
  );
  assert.equal(post.state, 'missed');
  assert.equal(post.published_at, null);
  assert.equal(post.delivery, 'reminder');
  assert.equal(env.store.data.approvals[post.approval_id].state, 'expired');
  const reminder = env.transport.sent.at(-1);
  assert.equal(reminder.kind, 'reminder');
  assert.match(reminder.text, /nothing posted/);
  assert.match(reminder.text, /arrived without an approval/);
  assert.match(reminder.text, /Copy this caption/);
  assert.match(reminder.text, /reply done/);
  assert.equal(env.store.reminders().length, 1);
});

test('an approved post goes out at its slot as a reminder package', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  assert.equal(post.state, 'approved');
  env.clock.set('2026-12-12T12:30:00.000Z');
  const actions = await runTick(env);
  assert.deepEqual(
    actions.map((action) => action.type),
    ['published'],
  );
  assert.equal(post.state, 'posted');
  assert.equal(post.delivery, 'reminder');
  assert.equal(post.published_at, '2026-12-12T12:30:00.000Z');
  assert.equal(post.late, false);
  assert.equal(env.transport.sent.at(-1).kind, 'reminder');
});

test('a nudge goes out once and only once', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  env.clock.set('2026-12-12T12:30:00.000Z');
  await runTick(env);
  const before = env.transport.sent.length;
  env.clock.advance(30);
  assert.deepEqual(await runTick(env), []);
  env.clock.advance(31);
  const actions = await runTick(env);
  assert.deepEqual(
    actions.map((action) => action.type),
    ['nudged'],
  );
  assert.equal(env.transport.sent.length, before + 1);
  assert.match(env.transport.sent.at(-1).text, /still not marked as posted/);
  env.clock.advance(120);
  assert.deepEqual(await runTick(env), []);
});

test('replying done stops the nudge', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  env.clock.set('2026-12-12T12:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'done',
    now: env.clock.now(),
  });
  assert.ok(post.confirmed_at);
  env.clock.advance(120);
  assert.deepEqual(await runTick(env), []);
});

test('a draft whose slot is already in the past misses straight away', async () => {
  const env = await makeEnv();
  const post = await drafted(env, '2026-12-11T19:30');
  const actions = await runTick(env);
  assert.deepEqual(
    actions.map((action) => action.type),
    ['missed'],
  );
  assert.equal(post.state, 'missed');
  assert.equal(env.transport.sent.at(-1).kind, 'reminder');
});

test('a failed send leaves the draft alone so the next tick retries', async () => {
  const env = await makeEnv({
    transport: {
      name: 'broken',
      sent: [],
      send: async () => {
        throw new Error('down');
      },
    },
  });
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await assert.rejects(() => runTick(env), /down/);
  assert.equal(post.state, 'drafted');
  assert.equal(env.store.approvals().length, 0);
});

test('a quiet tick after everything is done changes nothing', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  env.clock.set('2026-12-12T12:30:00.000Z');
  await runTick(env);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: post.id,
    text: 'done',
    now: env.clock.now(),
  });
  env.clock.advance(600);
  assert.deepEqual(await runTick(env), []);
});

test('an approval message can also be sent by hand, before the lead time', async () => {
  const env = await makeEnv();
  const post = await drafted(env, '2026-12-16T19:30');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  assert.equal(post.state, 'awaiting_approval');
  assert.equal(env.transport.sent.length, 1);
});

test('the ticker loop runs the tick and stops when asked', async () => {
  const env = await makeEnv();
  const post = await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  const lines = [];
  const loop = startLoop({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    intervalMinutes: 0.001,
    log: (line) => lines.push(line),
    now: env.clock.now,
  });
  await loop.run();
  loop.stop();
  await sleep(120);
  assert.equal(post.state, 'awaiting_approval');
  assert.equal(env.transport.sent.length, 1);
  assert.ok(lines.some((line) => line.includes('approval sent')));
  assert.ok(loop.nextRunAt() instanceof Date);
});

test('the loop reports a failed tick instead of crashing', async () => {
  const env = await makeEnv({
    transport: {
      name: 'broken',
      send: async () => {
        throw new Error('down');
      },
    },
  });
  await drafted(env);
  env.clock.set('2026-12-12T11:30:00.000Z');
  const lines = [];
  const loop = startLoop({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    intervalMinutes: 0.001,
    log: (line) => lines.push(line),
    now: env.clock.now,
  });
  await loop.run();
  loop.stop();
  assert.ok(lines.some((line) => line.includes('tick failed: down')));
});

test('the loop says when it will next run, and stops when asked', async () => {
  const env = await makeEnv();
  const loop = startLoop({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, intervalMinutes: 5, now: env.clock.now });
  assert.equal(loop.nextRunAt().toISOString(), '2026-12-12T03:05:00.000Z');
  loop.stop();
});

test('the loop runs with the defaults it ships when nothing is handed in', async () => {
  const env = await makeEnv({ start: new Date(Date.now() - 120 * 60000).toISOString() });
  await drafted(env, toWibStamp(new Date(Date.now() + 30 * 60000)));
  const loop = startLoop({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher });
  await loop.run();
  assert.ok(loop.nextRunAt() instanceof Date);
  loop.stop();
});
