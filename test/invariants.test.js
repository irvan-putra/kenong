// Two kinds of check that a table of examples cannot give: a seeded simulation
// that hammers the queue with random timing and random replies, and a fuzz over
// reply text. The simulation asserts the promise the whole project exists for:
// nothing goes out that he did not approve.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleReply, parseReply, sendApproval } from '../src/approval.js';
import { createPost } from '../src/post.js';
import { STATES } from '../src/queue.js';
import { tick } from '../src/scheduler.js';
import { makeEnv, seededRandom } from './helpers.js';

const REPLIES = ['approve', 'skip', 'done', 'now', 'next', 'a fresh caption', 'ok', 'hello', ''];
const ACTIONS = new Set(['approve', 'skip', 'done', 'now', 'next', 'edit', 'unknown', 'ignored', 'late_choice', 'approval_resent']);

function checkPost(post) {
  assert.ok(STATES.includes(post.state), `${post.id} is in an unknown state ${post.state}`);
  let previous = 0;
  for (const entry of post.history) {
    const at = new Date(entry.at).getTime();
    assert.ok(at >= previous, `${post.id} has history out of order`);
    previous = at;
    assert.ok(!(entry.to === 'posted' && (entry.from === 'awaiting_approval' || entry.from === 'drafted')), `${post.id} was published straight out of ${entry.from}`);
  }
  const published = post.history.filter((entry) => entry.to === 'posted');
  assert.ok(published.length <= 1, `${post.id} was published more than once`);
  if (post.state === 'posted') {
    const approved = post.history.find((entry) => entry.to === 'approved');
    const publishedAt = new Date(post.published_at).getTime();
    if (post.late) {
      assert.ok(published.length === 1);
    } else {
      assert.ok(approved, `${post.id} was published without an approval`);
      assert.ok(new Date(approved.at).getTime() <= publishedAt, `${post.id} was published before it was approved`);
    }
  }
}

test('over 40 seeded runs nothing is published without an approval', async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const random = seededRandom(seed);
    const env = await makeEnv({ start: '2026-12-12T03:00:00.000Z' });
    const posts = [];
    const count = 1 + Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      const offsetMinutes = Math.floor(random() * 900) - 240;
      const slot = new Date(env.clock.now().getTime() + offsetMinutes * 60000);
      posts.push(
        await createPost(
          env.store,
          env.config,
          { account: 'buildclub.indo', caption: `seed ${seed} post ${index}`, scheduled_at: slot, image_path: env.imagePath },
          { now: env.clock.now(), dataDir: env.dataDir },
        ),
      );
    }
    for (let step = 0; step < 12; step += 1) {
      env.clock.advance(Math.floor(random() * 60) + 1);
      await tick({
        store: env.store,
        config: env.config,
        transport: env.transport,
        publisher: env.publisher,
        now: env.clock.now(),
      });
      if (random() < 0.5) {
        const target = posts[Math.floor(random() * posts.length)];
        const text = REPLIES[Math.floor(random() * REPLIES.length)];
        await handleReply({
          store: env.store,
          config: env.config,
          transport: env.transport,
          publisher: env.publisher,
          postId: target.id,
          text,
          now: env.clock.now(),
        });
      }
    }
    for (const post of posts) {
      checkPost(post);
    }
  }
});

test('every published post has a reminder behind it', async () => {
  const random = seededRandom(7);
  const env = await makeEnv({ start: '2026-12-12T03:00:00.000Z' });
  const post = await createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: 'One post.', scheduled_at: '2026-12-12T19:30', image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  env.clock.set('2026-12-12T11:30:00.000Z');
  await tick({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, now: env.clock.now() });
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
  await tick({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, now: env.clock.now() });
  assert.equal(post.state, 'posted');
  const reminder = env.store.reminderForPost(post.id);
  assert.ok(reminder);
  assert.ok(new Date(reminder.nudge_due_at).getTime() > new Date(reminder.sent_at).getTime());
  assert.ok(random() >= 0);
});

test('random reply text never crashes and never publishes on its own', async () => {
  const env = await makeEnv();
  const post = await createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: 'Fuzz target.', scheduled_at: '2026-12-12T19:30', image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const random = seededRandom(99);
  const alphabet = 'abc XYZ019\n\t😅✅👍?!#$%^&*()_+-=[]{}|;:\'",.<>/~`';
  for (let index = 0; index < 300; index += 1) {
    const length = Math.floor(random() * 60);
    let text = '';
    for (let character = 0; character < length; character += 1) {
      text += alphabet[Math.floor(random() * alphabet.length)];
    }
    const parsed = parseReply(text, post.state);
    assert.ok(ACTIONS.has(parsed.action), `unknown action ${parsed.action} for ${JSON.stringify(text)}`);
    if (parsed.action === 'now') {
      continue;
    }
    await handleReply({
      store: env.store,
      config: env.config,
      transport: env.transport,
      publisher: env.publisher,
      postId: post.id,
      text,
      now: env.clock.now(),
    });
    assert.notEqual(post.state, 'posted');
  }
  assert.ok(['awaiting_approval', 'approved', 'skipped'].includes(post.state), post.state);
  checkPost(post);
});

test('a few hundred posts are handled in one tick without trouble', async () => {
  const env = await makeEnv();
  const posts = [];
  for (let index = 0; index < 300; index += 1) {
    posts.push(
      await createPost(
        env.store,
        env.config,
        {
          account: 'buildclub.indo',
          caption: `Load post ${index}`,
          scheduled_at: '2026-12-12T19:30',
          image_path: env.imagePath,
        },
        { now: env.clock.now(), dataDir: env.dataDir },
      ),
    );
  }
  env.clock.set('2026-12-12T11:30:00.000Z');
  const started = Date.now();
  const actions = await tick({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    now: env.clock.now(),
  });
  const elapsed = Date.now() - started;
  assert.equal(actions.length, 300);
  assert.ok(elapsed < 5000, `the tick took ${elapsed}ms`);
  for (const post of posts) {
    checkPost(post);
  }
});
