import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.js';

async function tempFile() {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-store-'));
  return join(dir, 'nested', 'state.json');
}

test('a missing queue file opens as an empty queue', async () => {
  const file = await tempFile();
  const store = await Store.open(file);
  assert.deepEqual(store.posts(), []);
  assert.deepEqual(store.approvals(), []);
  assert.deepEqual(store.reminders(), []);
});

test('a saved queue comes back the same', async () => {
  const file = await tempFile();
  const store = await Store.open(file);
  await store.mutate(() => {
    store.putPost({ id: 'post-1', state: 'drafted' });
    store.record({ at: 'now', type: 'drafted', post_id: 'post-1', detail: {} });
  });
  const reopened = await Store.open(file);
  assert.equal(reopened.getPost('post-1').state, 'drafted');
  assert.equal(reopened.eventsFor('post-1').length, 1);
  const raw = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(raw.version, 1);
});

test('parallel changes are written one at a time, none lost', async () => {
  const file = await tempFile();
  const store = await Store.open(file);
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      store.mutate(() => {
        store.putPost({ id: `post-${index}`, state: 'drafted' });
      }),
    ),
  );
  const reopened = await Store.open(file);
  assert.equal(reopened.posts().length, 20);
});

test('a broken queue file is reported, not silently replaced', async () => {
  const file = await tempFile();
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, '{not json');
  await assert.rejects(() => Store.open(file), /is not valid JSON/);
  await writeFile(file, '{"posts":[]}');
  await assert.rejects(() => Store.open(file), /is not a Kenong queue file/);
});

test('approvals and reminders can be found by their post', async () => {
  const file = await tempFile();
  const store = await Store.open(file);
  store.putApproval({ id: 'approval-1', post_id: 'post-1', state: 'pending' });
  store.putApproval({ id: 'approval-2', post_id: 'post-1', state: 'expired' });
  store.putReminder({ id: 'reminder-1', post_id: 'post-1', sent_at: 'now' });
  assert.equal(store.approvalForPost('post-1').id, 'approval-1');
  assert.equal(store.approvalForPost('post-2'), null);
  assert.equal(store.reminderForPost('post-1').id, 'reminder-1');
  assert.equal(store.reminderForPost('post-2'), null);
  assert.equal(store.getApproval('approval-2').state, 'expired');
  assert.throws(() => store.getApproval('approval-9'), /no approval with id/);
});

test('the event log keeps the newest changes when it gets long', async () => {
  const file = await tempFile();
  const store = await Store.open(file);
  for (let index = 0; index < 10050; index += 1) {
    store.record({ at: 'now', type: 'noise', post_id: 'post-1', detail: {} });
  }
  assert.equal(store.data.events.length, 10000);
});

test('looking up an unknown post says so', async () => {
  const store = await Store.open(await tempFile());
  assert.throws(() => store.getPost('post-missing'), /no post with id/);
});

test('a queue file that cannot be read says why', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-store-'));
  const file = join(dir, 'state.json');
  await writeFile(file, '{}');
  await chmod(file, 0o000);
  await assert.rejects(() => Store.open(file), /cannot read the queue file/);
  await chmod(file, 0o600);
});
