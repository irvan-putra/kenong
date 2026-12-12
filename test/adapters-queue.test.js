// What the queue does when a platform says no: retry what can be retried, and
// fall back to a reminder for the rest, with the reason kept in the history.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleReply, sendApproval } from '../src/approval.js';
import { createPost } from '../src/post.js';
import { createPublisher } from '../src/publishers/index.js';
import { tick } from '../src/scheduler.js';
import { makeEnv } from './helpers.js';
import { FIXTURES, mockFetch } from './mock-fetch.js';

const ENV = {
  KENONG_INSTAGRAM_TOKEN: 'test-instagram-token',
  KENONG_INSTAGRAM_USER_ID: '17841400000000000',
};

async function setup(overrides = {}) {
  const env = await makeEnv({
    overrides: {
      public_url: 'https://kenong.example',
      accounts: [{ id: 'buildclub.indo', platform: 'instagram', publisher: 'instagram' }],
      ...overrides,
    },
    start: '2026-12-12T11:00:00.000Z',
  });
  const post = await createPost(
    env.store,
    env.config,
    {
      account: 'buildclub.indo',
      caption: 'A post that should go out by itself.',
      scheduled_at: '2026-12-12T19:30',
      image_path: env.imagePath,
    },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: createPublisher(env.config, { env: ENV, dataDir: env.dataDir, fetchImpl: mockFetch([]) }),
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  env.clock.set('2026-12-12T12:30:00.000Z');
  return { env, post };
}

function publisherFor(env, fetchImpl) {
  return createPublisher(env.config, { env: ENV, dataDir: env.dataDir, fetchImpl });
}

function runTick(env, publisher) {
  return tick({ store: env.store, config: env.config, transport: env.transport, publisher, now: env.clock.now() });
}

test('a post for an Instagram account goes out through Instagram', async () => {
  const { env, post } = await setup();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: FIXTURES.instagramFinished }, { body: FIXTURES.instagramPublished }]);
  const actions = await runTick(env, publisherFor(env, fetchImpl));
  assert.deepEqual(
    actions.map((action) => action.type),
    ['published'],
  );
  assert.equal(post.state, 'posted');
  assert.equal(post.delivery, 'instagram');
  assert.equal(post.platform_post_id, '17912345678901234');
  assert.equal(env.store.reminders().length, 0);
  assert.equal(env.transport.sent.filter((message) => message.kind === 'reminder').length, 0);
  const published = env.store.eventsFor(post.id).find((event) => event.type === 'published');
  assert.equal(published.detail.delivery, 'instagram');
  assert.equal(published.detail.platform_post_id, '17912345678901234');
});

test('a rejected token turns the post into a reminder, with the reason on it', async () => {
  const { env, post } = await setup();
  const fetchImpl = mockFetch([{ status: 401, body: { error: { message: 'Invalid OAuth access token', code: 190 } } }]);
  const actions = await runTick(env, publisherFor(env, fetchImpl));
  assert.deepEqual(
    actions.map((action) => action.type),
    ['published'],
  );
  assert.equal(post.state, 'posted');
  assert.equal(post.delivery, 'reminder');
  assert.equal(post.platform_post_id, null);
  const failed = env.store.eventsFor(post.id).find((event) => event.type === 'platform_failed');
  assert.equal(failed.detail.kind, 'PlatformAuthError');
  assert.equal(failed.detail.platform, 'instagram');
  assert.equal(failed.detail.retryable, false);
  const fellBack = env.store.eventsFor(post.id).find((event) => event.type === 'platform_fell_back');
  assert.match(fellBack.detail.note, /^Instagram did not take it: did not accept the token/);
  const reminder = env.transport.sent.find((message) => message.kind === 'reminder');
  assert.match(reminder.text, /Instagram did not take it/);
  assert.match(reminder.text, /Copy this caption/);
});

test('a rate limit is retried, and the post waits instead of going out by hand', async () => {
  const { env, post } = await setup();
  const limited = mockFetch([{ status: 429, body: { error: { message: 'rate limited' } }, headers: { 'retry-after': '60' } }]);
  const first = await runTick(env, publisherFor(env, limited));
  assert.deepEqual(
    first.map((action) => action.type),
    ['deferred'],
  );
  assert.equal(post.state, 'approved');
  assert.equal(env.transport.sent.filter((message) => message.kind === 'reminder').length, 0);
  const failed = env.store.eventsFor(post.id).find((event) => event.type === 'platform_failed');
  assert.equal(failed.detail.retryable, true);
  assert.equal(failed.detail.attempt, 1);

  const ok = mockFetch([{ body: FIXTURES.instagramContainer }, { body: FIXTURES.instagramFinished }, { body: FIXTURES.instagramPublished }]);
  const second = await runTick(env, publisherFor(env, ok));
  assert.deepEqual(
    second.map((action) => action.type),
    ['published'],
  );
  assert.equal(post.delivery, 'instagram');
});

test('after the retry limit a rate limit falls back to a reminder too', async () => {
  const { env, post } = await setup({ platform_retry_limit: 2 });
  const limited = mockFetch([{ status: 429, body: { error: { message: 'rate limited' } } }]);
  const first = await runTick(env, publisherFor(env, limited));
  assert.deepEqual(
    first.map((action) => action.type),
    ['deferred'],
  );
  const second = await runTick(env, publisherFor(env, limited));
  assert.deepEqual(
    second.map((action) => action.type),
    ['published'],
  );
  assert.equal(post.delivery, 'reminder');
  const reminder = env.transport.sent.find((message) => message.kind === 'reminder');
  assert.match(reminder.text, /gave up after 2 attempts/);
});

test('a post for a reminder-only account still needs no credential at all', async () => {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  const post = await createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: 'Reminder only.', scheduled_at: '2026-12-12T19:30', image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const publisher = createPublisher(env.config, { env: {}, dataDir: env.dataDir });
  assert.deepEqual(publisher.adapters, []);
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher,
    postId: post.id,
    text: 'approve',
    now: env.clock.now(),
  });
  env.clock.set('2026-12-12T12:30:00.000Z');
  await runTick(env, publisher);
  assert.equal(post.delivery, 'reminder');
  assert.equal(post.state, 'posted');
});

test('a publisher refuses to start when an account asks for a platform without its credential', () => {
  const config = {
    accounts: [{ id: 'buildclub.indo', platform: 'instagram', publisher: 'instagram' }],
  };
  assert.throws(() => createPublisher(config, { env: {}, dataDir: '/tmp' }), /KENONG_INSTAGRAM_TOKEN/);
});
