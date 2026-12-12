// The gate. One message per post, one answer per message, and an approval that is
// spent at the slot. Nothing reaches a publisher without passing through here.

import { findAccount } from './config.js';
import { newId } from './ids.js';
import { checkCaption } from './post.js';
import { publishPost } from './publish.js';
import { transition } from './queue.js';
import { approvalMessage, editAckMessage, lateChoiceMessage, publishedMessage, rescheduledMessage } from './render.js';
import { nextSlotAfter, toWibStamp } from './time.js';

const APPROVE = new Set(['approve', 'approved', 'ok', 'okay', 'yes', 'y', 'go', '👍', '✅']);
const SKIP = new Set(['skip', 'no', 'nope', 'cancel', 'drop', 'x', '❌']);
const NOW = new Set(['now', 'publish now', 'post now', 'send now']);
const NEXT = new Set(['next', 'next slot', 'later']);
const DONE = new Set(['done', 'posted', 'sent', 'published']);

// Reads one reply. Anything that is not a keyword on a post that is waiting for
// an answer is taken as a new caption, which is how editing in chat is meant to
// work: the post keeps its identity and its slot.
export function parseReply(text, state) {
  if (typeof text !== 'string') {
    return { action: 'unknown' };
  }
  const trimmed = text.trim();
  if (trimmed === '') {
    return { action: 'unknown' };
  }
  const lowered = trimmed.toLowerCase();
  if (APPROVE.has(lowered)) {
    return { action: 'approve' };
  }
  if (SKIP.has(lowered)) {
    return { action: 'skip' };
  }
  if (NOW.has(lowered)) {
    return { action: 'now' };
  }
  if (NEXT.has(lowered)) {
    return { action: 'next' };
  }
  if (DONE.has(lowered)) {
    return { action: 'done' };
  }
  const edit = trimmed.match(/^(?:edit|caption)\b[:\s]*([\s\S]*)$/i);
  if (edit) {
    const caption = edit[1].trim();
    return caption === '' ? { action: 'unknown' } : { action: 'edit', caption };
  }
  if (state === 'awaiting_approval' || state === 'late_choice') {
    return { action: 'edit', caption: trimmed };
  }
  return { action: 'unknown' };
}

export async function sendApproval({ store, config, transport, post, now }) {
  const approval = {
    id: newId('approval', now),
    post_id: post.id,
    state: 'pending',
    sent_at: now.toISOString(),
    expires_at: post.scheduled_at,
    channel: transport.name ?? 'unknown',
    message_id: null,
    replies: [],
  };
  const message = approvalMessage(post, config);
  const sent = await transport.send(message);
  approval.message_id = sent?.messageId ?? null;
  store.putApproval(approval);
  const stored = store.getPost(post.id);
  stored.approval_id = approval.id;
  transition(stored, 'awaiting_approval', { reason: 'approval message sent', now });
  store.record({
    at: now.toISOString(),
    type: 'approval_sent',
    post_id: post.id,
    detail: { approval_id: approval.id, channel: approval.channel },
  });
  return { approval, message };
}

export function approvePost({ store, post, now, late = false }) {
  const approval = post.approval_id ? store.data.approvals[post.approval_id] : null;
  if (approval && approval.state === 'pending') {
    approval.state = late ? 'approved_late' : 'approved';
    approval.replied_at = now.toISOString();
  }
  transition(post, 'approved', { reason: late ? 'approved after its slot' : 'approved', now });
  store.record({ at: now.toISOString(), type: late ? 'approved_late' : 'approved', post_id: post.id, detail: {} });
}

function closeApproval(store, post, state, now) {
  const approval = post.approval_id ? store.data.approvals[post.approval_id] : null;
  if (approval && approval.state === 'pending') {
    approval.state = state;
    approval.replied_at = now.toISOString();
  }
}

function closeReminder(store, post, now) {
  const reminder = store.reminderForPost(post.id);
  if (reminder && !reminder.answered_at) {
    reminder.answered_at = now.toISOString();
  }
}

async function askLateChoice({ store, config, transport, post, now }) {
  transition(post, 'late_choice', { reason: 'approved after its slot', now });
  const message = lateChoiceMessage(post, config, now);
  await transport.send(message);
  store.record({ at: now.toISOString(), type: 'late_choice_asked', post_id: post.id, detail: {} });
  return message;
}

export async function handleReply({ store, config, transport, publisher, postId, text, now = new Date() }) {
  const post = store.getPost(postId);
  const parsed = parseReply(text, post.state);
  const result = { action: parsed.action, post, message: null };

  switch (parsed.action) {
    case 'approve': {
      if (post.state === 'drafted' || post.state === 'awaiting_approval') {
        if (new Date(post.scheduled_at).getTime() > now.getTime()) {
          approvePost({ store, post, now });
        } else {
          result.message = await askLateChoice({ store, config, transport, post, now });
          result.action = 'late_choice';
        }
      } else if (post.state === 'missed') {
        result.message = await askLateChoice({ store, config, transport, post, now });
        result.action = 'late_choice';
      } else {
        result.action = 'ignored';
      }
      break;
    }
    case 'edit': {
      if (post.state === 'drafted' || post.state === 'awaiting_approval' || post.state === 'late_choice') {
        const account = findAccount(config, post.account);
        post.caption = checkCaption(parsed.caption, account);
        post.updated_at = now.toISOString();
        post.history.push({ at: now.toISOString(), from: post.state, to: post.state, reason: 'caption edited' });
        store.record({
          at: now.toISOString(),
          type: 'caption_edited',
          post_id: post.id,
          detail: { characters: post.caption.length },
        });
        result.message = editAckMessage(post, config);
        await transport.send(result.message);
      } else {
        result.action = 'ignored';
      }
      break;
    }
    case 'skip': {
      if (post.state !== 'posted' && post.state !== 'skipped') {
        closeApproval(store, post, 'skipped', now);
        closeReminder(store, post, now);
        transition(post, 'skipped', { reason: 'skipped by reply', now });
        store.record({ at: now.toISOString(), type: 'skipped', post_id: post.id, detail: {} });
      } else {
        result.action = 'ignored';
      }
      break;
    }
    case 'now': {
      if (post.state === 'missed' || post.state === 'late_choice' || post.state === 'approved') {
        await publishPost({
          store,
          config,
          transport,
          publisher,
          post,
          now,
          late: true,
          reason: 'published now, after its slot',
        });
        closeReminder(store, post, now);
        result.message = publishedMessage(post, { late: true, delivery: post.delivery });
        await transport.send(result.message);
      } else {
        result.action = 'ignored';
      }
      break;
    }
    case 'next': {
      if (post.state === 'late_choice') {
        const when = nextSlotAfter(now, config.slots);
        post.scheduled_at = when.toISOString();
        post.scheduled_wib = toWibStamp(when);
        transition(post, 'approved', { reason: 'moved to the next slot', now });
        store.record({
          at: now.toISOString(),
          type: 'moved_to_next_slot',
          post_id: post.id,
          detail: { when: when.toISOString() },
        });
        result.message = rescheduledMessage(post, config);
        await transport.send(result.message);
      } else if (post.state === 'missed') {
        const when = nextSlotAfter(now, config.slots);
        post.scheduled_at = when.toISOString();
        post.scheduled_wib = toWibStamp(when);
        post.history.push({
          at: now.toISOString(),
          from: post.state,
          to: post.state,
          reason: 'moved to the next slot',
          scheduled_at_to: when.toISOString(),
        });
        const { approval } = await sendApproval({ store, config, transport, post, now });
        result.action = 'approval_resent';
        result.message = approvalMessage(post, config);
        store.record({
          at: now.toISOString(),
          type: 'moved_to_next_slot',
          post_id: post.id,
          detail: { when: when.toISOString(), approval_id: approval.id },
        });
      } else {
        result.action = 'ignored';
      }
      break;
    }
    case 'done': {
      if (post.state === 'posted' || post.state === 'missed') {
        post.confirmed_at = now.toISOString();
        post.updated_at = now.toISOString();
        closeReminder(store, post, now);
        store.record({ at: now.toISOString(), type: 'confirmed_posted', post_id: post.id, detail: { state: post.state } });
      } else {
        result.action = 'ignored';
      }
      break;
    }
    default: {
      store.record({
        at: now.toISOString(),
        type: 'reply_unrecognised',
        post_id: post.id,
        detail: { characters: typeof text === 'string' ? text.length : 0 },
      });
      break;
    }
  }
  return result;
}

export async function approveBatch({ store, ids, now = new Date() }) {
  const approved = [];
  const skipped = [];
  for (const id of ids) {
    let post;
    try {
      post = store.getPost(id);
    } catch (error) {
      skipped.push({ id, reason: error.message });
      continue;
    }
    if (post.state !== 'drafted' && post.state !== 'awaiting_approval') {
      skipped.push({ id, reason: `it is ${post.state}` });
      continue;
    }
    if (new Date(post.scheduled_at).getTime() <= now.getTime()) {
      skipped.push({ id, reason: 'its slot has already passed' });
      continue;
    }
    approvePost({ store, post, now });
    approved.push(id);
  }
  store.record({
    at: now.toISOString(),
    type: 'batch_approved',
    post_id: null,
    detail: { approved: approved.length, skipped: skipped.length },
  });
  return { approved, skipped };
}
