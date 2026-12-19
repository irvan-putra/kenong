import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPost } from '../src/post.js';
import { makeEnv, jpegBytes } from './helpers.js';

const draft = (overrides = {}) => ({
  account: 'buildclub.indo',
  caption: 'Three feed posts and a story for BlockX.',
  scheduled_at: '2026-12-12T19:30',
  ...overrides,
});

test('a draft keeps the account, the caption, the slot and the image', async () => {
  const env = await makeEnv();
  const post = await createPost(env.store, env.config, draft({ image_path: env.imagePath }), {
    now: env.clock.now(),
    dataDir: env.dataDir,
  });
  assert.equal(post.state, 'drafted');
  assert.equal(post.account, 'buildclub.indo');
  assert.equal(post.platform, 'instagram');
  assert.equal(post.scheduled_wib, '2026-12-12T19:30');
  assert.equal(post.scheduled_at, '2026-12-12T12:30:00.000Z');
  assert.match(post.image.path, /^blobs\/[0-9a-f]{64}\.jpg$/);
  assert.equal(post.image.bytes, jpegBytes().length);
  assert.equal(post.history.length, 1);
  assert.equal(env.store.posts().length, 1);
});

test('a caption is trimmed and its line endings normalised', async () => {
  const env = await makeEnv();
  const post = await createPost(env.store, env.config, draft({ image_path: env.imagePath, caption: '  line one\r\nline two  ' }), { now: env.clock.now(), dataDir: env.dataDir });
  assert.equal(post.caption, 'line one\nline two');
});

test('a draft can carry a first comment', async () => {
  const env = await makeEnv();
  const post = await createPost(env.store, env.config, draft({ image_path: env.imagePath, first_comment: 'Link in the first comment: https://aiupgrade.live/' }), {
    now: env.clock.now(),
    dataDir: env.dataDir,
  });
  assert.match(post.first_comment, /aiupgrade\.live/);
});

test('a base64 image is accepted and stored', async () => {
  const env = await makeEnv();
  const post = await createPost(env.store, env.config, draft({ image_base64: jpegBytes().toString('base64'), image_path: undefined }), { now: env.clock.now(), dataDir: env.dataDir });
  assert.equal(post.image.mime, 'image/jpeg');
});

test('bad drafts are refused with a plain reason', async () => {
  const env = await makeEnv();
  const now = env.clock.now();
  const cases = [
    [draft({ image_path: env.imagePath, account: 'nobody' }), /no account called "nobody"/],
    [draft({ image_path: env.imagePath, caption: '   ' }), /the caption is empty/],
    [draft({ image_path: env.imagePath, caption: 'x'.repeat(2201) }), /over the 2200/],
    [draft({ image_path: '/no/such/photo.jpg' }), /cannot read the image/],
    [draft({ image_path: env.imagePath, scheduled_at: '2026-02-30T10:00' }), /not a real date/],
    [draft({ image_path: env.imagePath, account: '' }), /needs an account/],
    [draft({}), /needs an image_path or an image_base64/],
    [draft({ image_path: env.imagePath, first_comment: '' }), /first comment is empty/],
  ];
  for (const [input, pattern] of cases) {
    await assert.rejects(() => createPost(env.store, env.config, input, { now, dataDir: env.dataDir }), pattern);
  }
  assert.equal(env.store.posts().length, 0);
  await assert.rejects(() => createPost(env.store, env.config, null, { now, dataDir: env.dataDir }), /has to be an object/);
});

test('an account can set its own caption limit', async () => {
  const env = await makeEnv({
    overrides: { accounts: [{ id: 'buildclub.indo', platform: 'instagram', note: 'short one', max_caption: 10 }] },
  });
  await assert.rejects(() => createPost(env.store, env.config, draft({ image_path: env.imagePath }), { now: env.clock.now(), dataDir: env.dataDir }), /over the 10 this account allows/);
});

test('a caption that is not text, or carries a null byte, is refused', async () => {
  const env = await makeEnv();
  await assert.rejects(() => createPost(env.store, env.config, draft({ caption: 42, image_path: env.imagePath }), { now: env.clock.now(), dataDir: env.dataDir }), /the caption has to be text/);
  await assert.rejects(() => createPost(env.store, env.config, draft({ caption: 'a\u0000b', image_path: env.imagePath }), { now: env.clock.now(), dataDir: env.dataDir }), /contains a null byte/);
});
