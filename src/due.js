// A small read-only answer to one question: what needs him now, and when is the
// next slot. Something outside Kenong reads this and decides whether to nudge;
// nothing here sends anything.

import { formatWib, minutesBetween, nextSlotAfter } from './time.js';

function waitingSince(store, post) {
  if (post.state === 'awaiting_approval' && post.approval_id) {
    const approval = store.data.approvals[post.approval_id];
    if (approval?.sent_at) {
      return approval.sent_at;
    }
  }
  const last = post.history.at(-1);
  return last?.at ?? post.updated_at;
}

export function attentionKind(post) {
  if (post.state === 'awaiting_approval') {
    return 'approval_waiting';
  }
  if (post.state === 'late_choice') {
    return 'late_choice_waiting';
  }
  if (post.state === 'missed') {
    return 'missed_waiting';
  }
  if (post.state === 'posted' && post.delivery === 'reminder' && !post.confirmed_at) {
    return 'post_by_hand';
  }
  return null;
}

export function dueSummary({ store, config, pagePath = null, pageUrl = null, now = new Date() }) {
  const needsAttention = [];
  for (const post of store.posts()) {
    const kind = attentionKind(post);
    if (!kind) {
      continue;
    }
    const slot = new Date(post.scheduled_at);
    needsAttention.push({
      post_id: post.id,
      kind,
      account: post.account,
      platform: post.platform,
      slot_at: post.scheduled_at,
      slot_wib: formatWib(slot),
      waiting_since: waitingSince(store, post),
      minutes_until_slot: minutesBetween(now, slot),
      overdue: slot.getTime() < now.getTime(),
    });
  }
  needsAttention.sort((left, right) => left.slot_at.localeCompare(right.slot_at));
  const nextSlot = nextSlotAfter(now, config.slots);
  return {
    generated_at: now.toISOString(),
    timezone: config.timezone,
    slots: config.slots,
    next_slot_at: nextSlot.toISOString(),
    next_slot_wib: formatWib(nextSlot),
    count: needsAttention.length,
    nothing_due: needsAttention.length === 0,
    needs_attention: needsAttention,
    page_path: pagePath,
    page_url: pageUrl,
  };
}
