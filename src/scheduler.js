// The tick. Every five minutes the process asks the queue one question: what is
// due now? Asking twice in the same minute changes nothing, because every step is
// keyed off a state the step itself moves.

import { sendApproval } from './approval.js';
import { deliver, publishPost } from './publish.js';
import { nudgeMessage } from './render.js';
import { transition } from './queue.js';
import { addMinutes } from './time.js';

// A draft is put in front of him this long before its slot, so a week's posts
// arrive one message per post rather than in a burst.
export function submitAt(post, config) {
  return new Date(new Date(post.scheduled_at).getTime() - config.approval_lead_minutes * 60000);
}

/**
 * One pass of the tick: what is due now, and what to do about each thing.
 * @param {{store: any, config: any, transport: any, publisher: any, now?: Date, log?: (line: string) => void}} o
 * @returns {Promise<any[]>} what this pass did
 */
export async function tick({ store, config, transport, publisher, now = new Date(), log = () => {} }) {
  const actions = [];
  const ordered = store.posts().sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at));

  for (const post of ordered) {
    if (post.state !== 'drafted') {
      continue;
    }
    if (submitAt(post, config).getTime() > now.getTime()) {
      continue;
    }
    if (new Date(post.scheduled_at).getTime() <= now.getTime()) {
      continue;
    }
    const { message } = await sendApproval({ store, config, transport, post, now });
    actions.push({ type: 'approval_sent', post_id: post.id, message });
    log(`approval sent for ${post.id}`);
  }

  for (const post of ordered) {
    if (post.state !== 'awaiting_approval' && post.state !== 'drafted') {
      continue;
    }
    if (new Date(post.scheduled_at).getTime() > now.getTime()) {
      continue;
    }
    const approval = post.approval_id ? store.data.approvals[post.approval_id] : null;
    if (approval && approval.state === 'pending') {
      approval.state = 'expired';
      approval.expired_at = now.toISOString();
    }
    transition(post, 'missed', { reason: 'its slot passed without an approval', now });
    const outcome = await deliver({ store, config, transport, publisher, post, now });
    store.record({
      at: now.toISOString(),
      type: 'missed',
      post_id: post.id,
      detail: { delivery: outcome.delivery },
    });
    actions.push({ type: 'missed', post_id: post.id, message: outcome.message });
    log(`slot missed for ${post.id}, reminder sent`);
  }

  for (const post of ordered) {
    if (post.state !== 'approved') {
      continue;
    }
    if (new Date(post.scheduled_at).getTime() > now.getTime()) {
      continue;
    }
    const outcome = await publishPost({ store, config, transport, publisher, post, now, late: false, reason: 'published at its slot' });
    if (outcome.deferred) {
      actions.push({ type: 'deferred', post_id: post.id, platform: outcome.error.platform, kind: outcome.error.name });
      log(`${outcome.error.platform} deferred ${post.id}: ${outcome.error.message}`);
      continue;
    }
    actions.push({ type: 'published', post_id: post.id, delivery: outcome.delivery });
    log(outcome.fellBack ? `${post.id} fell back to a reminder after ${outcome.failure.platform} refused it` : `published ${post.id} through ${outcome.delivery}`);
  }

  for (const reminder of store.reminders()) {
    if (reminder.nudged_at) {
      continue;
    }
    if (new Date(reminder.nudge_due_at).getTime() > now.getTime()) {
      continue;
    }
    const post = store.data.posts[reminder.post_id];
    if (!post || (post.state !== 'posted' && post.state !== 'missed')) {
      continue;
    }
    if (post.confirmed_at) {
      continue;
    }
    const message = nudgeMessage(post);
    await transport.send(message);
    reminder.nudged_at = now.toISOString();
    store.record({ at: now.toISOString(), type: 'nudged', post_id: post.id, detail: {} });
    actions.push({ type: 'nudged', post_id: post.id, message });
    log(`nudged ${post.id}`);
  }

  return actions;
}

// The one place that decides how often the tick runs.
/**
 * The loop that runs the tick, and the handle that stops it.
 * @param {{store: any, config: any, transport: any, publisher: any, intervalMinutes?: number, log?: (line: string) => void, now?: () => Date}} o
 * @returns {{run: () => Promise<void>, stop: () => void, nextRunAt: () => Date}} the loop's handle
 */
export function startLoop({ store, config, transport, publisher, intervalMinutes = 5, log = () => {}, now = () => new Date() }) {
  const run = async () => {
    try {
      await store.mutate(() => tick({ store, config, transport, publisher, now: now(), log }));
    } catch (error) {
      log(`tick failed: ${error.message}`);
    }
  };
  const timer = setInterval(run, intervalMinutes * 60000);
  timer.unref?.();
  return { run, stop: () => clearInterval(timer), nextRunAt: () => addMinutes(now(), intervalMinutes) };
}
