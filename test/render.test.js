import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalMessage, editAckMessage, lateChoiceMessage, nudgeMessage, publishedMessage, reminderMessage, rescheduledMessage, summarise } from '../src/render.js';
import { parseWib } from '../src/time.js';
import { testConfig } from './helpers.js';

const config = testConfig();
const post = {
  id: 'post-1',
  account: 'buildclub.indo',
  platform: 'instagram',
  caption: 'First line\nsecond line',
  first_comment: null,
  image: { path: 'blobs/abc.jpg', sha256: 'abc', mime: 'image/jpeg', bytes: 1024 },
  scheduled_at: parseWib('2026-12-20T19:30').toISOString(),
  scheduled_wib: '2026-12-20T19:30',
  state: 'awaiting_approval',
  delivery: null,
};

test('the approval message carries what will go out, not a description of it', () => {
  const message = approvalMessage(post, config);
  assert.equal(message.kind, 'approval');
  assert.equal(message.image_path, 'blobs/abc.jpg');
  assert.equal(message.image.sha256, 'abc');
  assert.equal(message.caption, post.caption);
  assert.match(message.text, /Account: buildclub\.indo \(instagram\)/);
  assert.match(message.text, /Time: Sun 20 Dec 2026, 19:30 WIB/);
  assert.match(message.text, /blobs\/abc\.jpg · image\/jpeg · 1024 bytes/);
  assert.match(message.text, /Caption \(22 characters\)/);
  assert.match(message.text, /First line\nsecond line/);
  assert.match(message.text, /reminder only/);
  assert.match(message.text, /spent at the scheduled time/);
});

test('a first comment shows up when there is one', () => {
  const message = approvalMessage({ ...post, first_comment: 'Link below.' }, config);
  assert.match(message.text, /First comment:/);
  assert.match(message.text, /Link below\./);
  const reminder = reminderMessage({ ...post, first_comment: 'Link below.' });
  assert.match(reminder.text, /First comment:/);
});

test('the reminder package has the caption, the image and the checklist', () => {
  const message = reminderMessage(post, { config, nudgeMinutes: 45, now: parseWib('2026-12-20T18:00') });
  assert.equal(message.kind, 'reminder');
  assert.match(message.text, /reminder to post/);
  assert.match(message.text, /Copy this caption:/);
  assert.match(message.text, /open Instagram, post this image with this caption, then reply done/);
  assert.match(message.text, /Delivery: reminder only/);
  assert.match(message.text, /One nudge in 45 minutes/);
  assert.doesNotMatch(message.text, /which has passed/);
});

test('a reminder for a missed slot says nothing posted', () => {
  const message = reminderMessage(post, { config, missed: true, now: parseWib('2026-12-20T19:30') });
  assert.match(message.text, /reminder to post \(nothing posted\)/);
  assert.match(message.text, /arrived without an approval, so nothing posted/);
});

test('a reminder sent at the slot does not read as late', () => {
  const message = reminderMessage(post, { config, now: parseWib('2026-12-20T19:30') });
  assert.doesNotMatch(message.text, /which has passed/);
  assert.match(message.text, /^Kenong · reminder to post$/m);
});

test('a reminder for a slot that has passed says so', () => {
  const message = reminderMessage(post, { config, now: parseWib('2026-12-20T21:00') });
  assert.match(message.text, /its slot has passed/);
  assert.match(message.text, /Sun 20 Dec 2026, 19:30 WIB, which has passed/);
});

test('the late choice message offers now or next, with the slots named', () => {
  const message = lateChoiceMessage(post, config, parseWib('2026-12-20T20:00'));
  assert.equal(message.kind, 'late_choice');
  assert.match(message.text, /missed its slot/);
  assert.match(message.text, /Nothing was posted: buildclub\.indo \(instagram\)/);
  assert.match(message.text, /Reply now to publish it now, or next/);
  assert.match(message.text, /Slots run at 19:30 WIB/);
  const noSlots = lateChoiceMessage(post, { ...config, slots: [] }, parseWib('2026-12-20T20:00'));
  assert.doesNotMatch(noSlots.text, /Slots run at/);
});

test('the other messages say one thing each', () => {
  assert.match(nudgeMessage(post).text, /still not marked as posted/);
  assert.match(editAckMessage(post, config).text, /caption updated/);
  assert.match(rescheduledMessage(post, config).text, /moved to the next slot/);
  const published = publishedMessage(post, { late: false, delivery: 'reminder' });
  assert.match(published.text, /published/);
  assert.match(published.text, /posted by hand/);
  const late = publishedMessage(post, { late: true, delivery: 'api' });
  assert.match(late.text, /published late/);
  assert.match(late.text, /Delivery: api/);
  assert.match(late.text, /went out after its slot/);
});

test('a one line summary is readable in a terminal', () => {
  const line = summarise(post);
  assert.match(line, /^post-1 awaiting_approval/);
  assert.match(line, /buildclub\.indo 2026-12-20 19:30 First line second line/);
});

test('a post with no platform still gets a checklist that reads', () => {
  const message = reminderMessage({ ...post, platform: undefined }, { config });
  assert.match(message.text, /Checklist: open , post this image/);
});
