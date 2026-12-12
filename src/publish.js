// One queue, one history: whether a post goes out through a platform API or as a
// reminder package is the publisher's business, and everything else stays the
// same. This version only ships the reminder publisher.

import { transition } from './queue.js';

export async function deliver({ store, config, transport, publisher, post, now }) {
  const outcome = await publisher.publish({ post, transport, config, now });
  if (outcome.reminder) {
    store.putReminder(outcome.reminder);
  }
  const stored = store.getPost(post.id);
  stored.delivery = outcome.delivery;
  stored.updated_at = now.toISOString();
  return outcome;
}

export async function publishPost({ store, config, transport, publisher, post, now, late = false, reason = 'published' }) {
  const outcome = await deliver({ store, config, transport, publisher, post, now });
  const stored = store.getPost(post.id);
  stored.published_at = now.toISOString();
  stored.late = late;
  transition(stored, 'posted', { reason, now });
  store.record({
    at: now.toISOString(),
    type: 'published',
    post_id: post.id,
    detail: { delivery: outcome.delivery, late },
  });
  return outcome;
}
