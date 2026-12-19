import { actionsFor, stateLabel } from '../src/page.js';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { handleReply, sendApproval } from '../src/approval.js';
import { renderApprovalPage } from '../src/page.js';
import { createPost } from '../src/post.js';
import { tick } from '../src/scheduler.js';
import { jpegWithSize, makeEnv } from './helpers.js';

const PAGE_KEY = 'page-key-for-tests-0123456789';

async function setup() {
  const env = await makeEnv({ start: '2026-12-12T11:00:00.000Z' });
  await writeFile(env.imagePath, jpegWithSize(1080, 1350));
  return env;
}

async function draft(env, caption, scheduledAt = '2026-12-12T19:30') {
  return createPost(env.store, env.config, { account: 'buildclub.indo', caption, scheduled_at: scheduledAt, image_path: env.imagePath }, { now: env.clock.now(), dataDir: env.dataDir });
}

function render(env) {
  return renderApprovalPage({
    store: env.store,
    config: env.config,
    pageKey: PAGE_KEY,
    dataDir: env.dataDir,
    now: env.clock.now(),
  });
}

test('a post waiting for approval is a card with the image, the caption and three answers', async () => {
  const env = await setup();
  const post = await draft(env, 'BlockX is three feed posts and a story.');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const html = await render(env);
  assert.match(html, /<h1>Kenong<\/h1>/);
  assert.match(html, /1 post needs you\./);
  assert.match(html, /buildclub\.indo/);
  assert.match(html, /Sat 12 Dec 2026, 19:30 WIB/);
  assert.match(html, /1080 × 1350 px, shown at its full size/);
  assert.match(html, new RegExp(`/approve/${PAGE_KEY}/image/[0-9a-f]{64}\\.jpg`));
  assert.match(html, /BlockX is three feed posts and a story\./);
  assert.match(html, /data-action="approve">Approve/);
  assert.match(html, /data-action="edit"[^>]*>Save caption/);
  assert.match(html, /data-action="skip"[^>]*>Skip/);
  assert.match(html, /<textarea id="caption-[^"]+" data-caption>/);
  assert.match(html, new RegExp(`const base = "/approve/${PAGE_KEY}"`));
  assert.match(html, /noindex/);
});

test('a caption is escaped, never injected into the page', async () => {
  const env = await setup();
  const post = await draft(env, '<script>alert("x")</script> & "quotes"');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const html = await render(env);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &quot;quotes&quot;/);
});

test('a missed post and a late approval offer now or next', async () => {
  const env = await setup();
  const missed = await draft(env, 'The mentor ask.', '2026-12-11T19:30');
  await tick({ store: env.store, config: env.config, transport: env.transport, publisher: env.publisher, now: env.clock.now() });
  assert.equal(missed.state, 'missed');
  const late = await draft(env, 'Approved too late.');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post: late, now: env.clock.now() });
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: late.id,
    text: 'approve',
    now: new Date('2026-12-12T12:31:00.000Z'),
  });
  assert.equal(late.state, 'late_choice');
  const html = await render(env);
  assert.match(html, /missed its slot/);
  assert.match(html, /approved late: now or next/);
  assert.match(html, /data-action="now">Publish now/);
  assert.match(html, /data-action="next">Next slot/);
});

test('a reminder waiting to be posted by hand can be marked posted', async () => {
  const env = await setup();
  const post = await draft(env, 'Post this one by hand.');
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
  await tick({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    now: new Date('2026-12-12T12:30:00.000Z'),
  });
  assert.equal(post.state, 'posted');
  const html = await render(env);
  assert.match(html, /To post by hand/);
  assert.match(html, /post it by hand/);
  assert.match(html, /data-action="done">Mark posted/);
});

test('an image missing from disk is reported instead of breaking the page', async () => {
  const env = await setup();
  const post = await draft(env, 'Its image is gone.');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  await rm(join(env.dataDir, 'blobs'), { recursive: true, force: true });
  const html = await render(env);
  assert.match(html, /size not readable from the file/);
  assert.match(html, /Its image is gone\./);
});

test('an empty queue says so plainly', async () => {
  const env = await setup();
  const html = await render(env);
  assert.match(html, /Nothing is waiting for you\./);
  assert.match(html, /No drafts are waiting for approval\./);
  assert.match(html, /Nothing is approved for a future slot\./);
  assert.match(html, /Nothing has gone out yet\./);
});

test('approved posts and finished posts are listed without actions', async () => {
  const env = await setup();
  const upcoming = await draft(env, 'Coming up on Sunday.', '2026-12-13T19:30');
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post: upcoming, now: env.clock.now() });
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: upcoming.id,
    text: 'approve',
    now: env.clock.now(),
  });
  const dropped = await draft(env, 'Dropped on purpose.', '2026-12-13T19:30');
  await handleReply({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    postId: dropped.id,
    text: 'skip',
    now: env.clock.now(),
  });
  const html = await render(env);
  assert.match(html, /Coming up/);
  assert.match(html, /Coming up on Sunday\./);
  assert.match(html, /Recent/);
  assert.match(html, /skipped · <strong>buildclub\.indo<\/strong>/);
  assert.match(html, /Dropped on purpose\./);
});

test('each state has the label the page shows for it', () => {
  assert.equal(stateLabel({ state: 'approved' }).text, 'approved');
  assert.equal(stateLabel({ state: 'skipped' }).text, 'skipped');
  assert.equal(stateLabel({ state: 'drafted' }).text, 'drafted');
  assert.equal(stateLabel({ state: 'posted', confirmed_at: '2026-12-12T12:30:00.000Z' }).text, 'posted');
});

test('a state the page has no answers for gets no buttons', () => {
  assert.deepEqual(actionsFor({ state: 'drafted' }), []);
});

test('a card without an account note, and one with a first comment, print what there is', async () => {
  const env = await setup();
  const post = await createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: 'A caption.', first_comment: 'The link goes here.', scheduled_at: '2026-12-12T19:30', image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  await sendApproval({ store: env.store, config: env.config, transport: env.transport, post, now: env.clock.now() });
  const withComment = await render(env);
  assert.match(withComment, /First comment:/);
  assert.match(withComment, /The link goes here\./);
  const withoutNote = await renderApprovalPage({
    store: env.store,
    config: { ...env.config, accounts: [{ id: 'buildclub.indo', platform: 'instagram' }] },
    pageKey: PAGE_KEY,
    dataDir: env.dataDir,
    now: env.clock.now(),
  });
  assert.doesNotMatch(withoutNote, /<span class="muted">·/);
});
