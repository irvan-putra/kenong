// One queue, one history: whether a post goes out through a platform API or as a
// reminder package is the publisher's business, and everything else stays the
// same. A platform failure the queue cannot retry falls back to a reminder,
// because a token that expired should cost him a minute, not the post.

import { PlatformError } from './platforms/errors.js';
import { createReminderPublisher } from './publishers/reminder.js';
import { transition } from './queue.js';

const reminder = createReminderPublisher();

export async function deliver({ store, config, transport, publisher, post, now }) {
  let outcome;
  try {
    outcome = await publisher.publish({ post, transport, config, now });
  } catch (error) {
    if (!(error instanceof PlatformError)) {
      throw error;
    }
    const attempt = (post.platform_attempts ?? 0) + 1;
    post.platform_attempts = attempt;
    const limit = config.platform_retry_limit ?? 3;
    store.record({
      at: now.toISOString(),
      type: 'platform_failed',
      post_id: post.id,
      detail: {
        platform: error.platform,
        kind: error.name,
        code: error.code ?? null,
        message: error.message,
        attempt,
        retryable: error.retryable,
      },
    });
    if (error.retryable && attempt < limit) {
      return { deferred: true, error, attempt };
    }
    const label = error.platform.charAt(0).toUpperCase() + error.platform.slice(1);
    const note = `${label} did not take it: ${error.message}${error.retryable ? ` (gave up after ${attempt} attempts)` : ''}`;
    const fallback = await reminder.publish({ post, transport, config, now, note });
    store.record({
      at: now.toISOString(),
      type: 'platform_fell_back',
      post_id: post.id,
      detail: { platform: error.platform, kind: error.name, note },
    });
    outcome = { ...fallback, fellBack: true, failure: error };
  }
  if (outcome.reminder) {
    store.putReminder(outcome.reminder);
  }
  const stored = store.getPost(post.id);
  stored.delivery = outcome.delivery;
  stored.platform_post_id = outcome.platform_post_id ?? null;
  stored.updated_at = now.toISOString();
  return outcome;
}

export async function publishPost({ store, config, transport, publisher, post, now, late = false, reason = 'published' }) {
  const outcome = await deliver({ store, config, transport, publisher, post, now });
  if (outcome.deferred) {
    return outcome;
  }
  const stored = store.getPost(post.id);
  stored.published_at = now.toISOString();
  stored.late = late;
  transition(stored, 'posted', { reason, now });
  store.record({
    at: now.toISOString(),
    type: 'published',
    post_id: post.id,
    detail: { delivery: outcome.delivery, late, platform_post_id: outcome.platform_post_id ?? null },
  });
  return outcome;
}
