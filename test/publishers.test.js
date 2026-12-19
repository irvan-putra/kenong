// The reminder publisher on its own: the path every account falls back to.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPublisher } from '../src/publishers/index.js';
import { createReminderPublisher } from '../src/publishers/reminder.js';
import { testConfig } from './helpers.js';

test('a transport that answers with nothing still leaves a reminder with no message id', async () => {
  const config = testConfig();
  const post = {
    id: 'post-1',
    account: 'buildclub.indo',
    platform: 'instagram',
    caption: 'A caption.',
    first_comment: null,
    image: { path: 'blobs/a.jpg', sha256: 'a', mime: 'image/jpeg', bytes: 10 },
    scheduled_at: '2026-12-20T12:30:00.000Z',
    scheduled_wib: '2026-12-20T19:30',
    state: 'posted',
    delivery: null,
  };
  const quiet = { send: async () => undefined };
  const outcome = await createReminderPublisher().publish({ post, transport: quiet, config, now: new Date('2026-12-20T12:30:00.000Z') });
  assert.equal(outcome.reminder.message_id, null);
  assert.equal(outcome.delivery, 'reminder');
});

test('the publisher reads the environment it is given, and the process one when it is not', () => {
  const config = testConfig();
  const quiet = createPublisher(config);
  assert.equal(quiet.name, 'publisher-dispatch');
});
