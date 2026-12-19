// Every message Kenong sends, built in one place so the wording is testable and
// the transport only has to deliver it. Nothing here talks to a network.

import { formatWib, wibParts } from './time.js';

function fence(text) {
  return ['```', text, '```'].join('\n');
}

function platformName(post) {
  const name = post.platform ?? '';
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function accountLine(post, config) {
  const account = config.accounts.find((candidate) => candidate.id === post.account);
  const note = account?.note ?? 'reminder only, no API wired yet';
  return { label: `${post.account} (${post.platform})`, note };
}

function imageLine(post) {
  return `${post.image.path} · ${post.image.mime} · ${post.image.bytes} bytes`;
}

function envelope(post, kind, text, extra = {}) {
  return {
    kind,
    post_id: post.id,
    text,
    image_path: post.image.path,
    image: { sha256: post.image.sha256, mime: post.image.mime, bytes: post.image.bytes },
    ...extra,
  };
}

export function approvalMessage(post, config) {
  const { label, note } = accountLine(post, config);
  const lines = [
    'Kenong · approval needed',
    '',
    `Account: ${label}`,
    `Time: ${formatWib(new Date(post.scheduled_at))}`,
    `Image: ${imageLine(post)}`,
    `Delivery: ${note}`,
    '',
    `Caption (${post.caption.length} characters):`,
    fence(post.caption),
  ];
  if (post.first_comment) {
    lines.push('First comment:', fence(post.first_comment));
  }
  lines.push('', 'Reply approve, edit followed by a new caption, or skip.', 'This approval is spent at the scheduled time: if it passes unapproved, nothing posts and the slot turns into a reminder.');
  return envelope(post, 'approval', lines.join('\n'), {
    caption: post.caption,
    reply_hint: 'approve | edit <new caption> | skip',
  });
}

/**
 * The message that carries everything needed to post by hand.
 * @param {any} post
 * @param {{config?: object, nudgeMinutes?: number, now?: Date, missed?: boolean, note?: string|null}} [options]
 * @returns {any} the envelope a transport sends
 */
export function reminderMessage(post, { config, nudgeMinutes = 60, now = new Date(), missed = false, note = null } = {}) {
  const { label, note: accountNote } = accountLine(post, config ?? { accounts: [] });
  const scheduled = new Date(post.scheduled_at);
  const passed = now.getTime() - scheduled.getTime() > 60000;
  const deliveryNote = note ? `${accountNote}. ${note}` : accountNote;
  const heading = missed ? 'Kenong · reminder to post (nothing posted)' : 'Kenong · reminder to post';
  const lines = [passed ? `${heading}, its slot has passed` : heading, ''];
  if (missed) {
    lines.push('This slot arrived without an approval, so nothing posted.', '');
  }
  lines.push(`Account: ${label}`, `Time: ${formatWib(scheduled)}${passed ? ', which has passed' : ''}`, `Delivery: ${deliveryNote}`, '', 'Copy this caption:', fence(post.caption));
  if (post.first_comment) {
    lines.push('First comment:', fence(post.first_comment));
  }
  lines.push(
    '',
    `Image: ${imageLine(post)}`,
    `Checklist: open ${platformName(post)}, post this image with this caption, then reply done.`,
    `Reply done once it is up. One nudge in ${nudgeMinutes} minutes if it is not.`,
  );
  return envelope(post, 'reminder', lines.join('\n'), { reply_hint: 'done | skip' });
}

export function lateChoiceMessage(post, config) {
  const { label } = accountLine(post, config);
  const nextSlot = config.slots?.length ? config.slots.join(', ') : '';
  const lines = [
    'Kenong · this one missed its slot',
    '',
    `Nothing was posted: ${label} at ${formatWib(new Date(post.scheduled_at))} was not approved before its slot.`,
    'Reply now to publish it now, or next to move it to the next slot.',
  ];
  if (nextSlot) {
    lines.push(`Slots run at ${nextSlot} WIB.`);
  }
  return envelope(post, 'late_choice', lines.join('\n'), { reply_hint: 'now | next | skip' });
}

export function nudgeMessage(post) {
  const lines = [
    'Kenong · still not marked as posted',
    '',
    `Account: ${post.account} (${post.platform})`,
    `Time: ${formatWib(new Date(post.scheduled_at))}`,
    'Reply done when it is up, or skip to close it out.',
  ];
  return envelope(post, 'nudge', lines.join('\n'), { reply_hint: 'done | skip' });
}

export function editAckMessage(post, config) {
  const { label } = accountLine(post, config);
  const lines = [
    'Kenong · caption updated',
    '',
    `Account: ${label}`,
    `Time: ${formatWib(new Date(post.scheduled_at))}`,
    `Caption (${post.caption.length} characters):`,
    fence(post.caption),
    '',
    'Reply approve to keep it, or edit again.',
  ];
  return envelope(post, 'edit_ack', lines.join('\n'), { reply_hint: 'approve | edit <new caption> | skip' });
}

export function rescheduledMessage(post, config) {
  const { label } = accountLine(post, config);
  const lines = ['Kenong · moved to the next slot', '', `Account: ${label}`, `New time: ${formatWib(new Date(post.scheduled_at))}`, 'Reply approve to keep it at the new time, or skip.'];
  return envelope(post, 'rescheduled', lines.join('\n'), { reply_hint: 'approve | skip' });
}

export function publishedMessage(post, { late = false, delivery = 'reminder' } = {}) {
  const when = formatWib(new Date(post.scheduled_at));
  const heading = late ? 'Kenong · published late' : 'Kenong · published';
  const lines = [
    heading,
    '',
    `Account: ${post.account} (${post.platform})`,
    `Slot: ${when}`,
    delivery === 'reminder' ? 'Delivery: the reminder package was sent, so this one is posted by hand.' : `Delivery: ${delivery}.`,
    late ? 'It went out after its slot, and the history keeps that.' : 'The history keeps the slot it went out in.',
  ];
  return envelope(post, 'published', lines.join('\n'));
}

// A quiet one-line summary for the CLI and the server, not for chat.
export function summarise(post) {
  const parts = wibParts(new Date(post.scheduled_at));
  return `${post.id} ${post.state.padEnd(17)} ${post.account} ${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')} ${post.caption.slice(0, 40).replace(/\n/g, ' ')}`;
}
