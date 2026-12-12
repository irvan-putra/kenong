// Turning what he typed into a queued draft: the account has to exist, the
// caption has to fit, the slot has to be a real Jakarta time, and the image has
// to be a JPEG or PNG that gets stored by content hash.

import { ingestImage, ingestImageBytes } from './blobs.js';
import { findAccount } from './config.js';
import { ValidationError } from './errors.js';
import { newId } from './ids.js';
import { parseWib, toWibStamp } from './time.js';

export const DEFAULT_MAX_CAPTION = 2200;

export function checkCaption(caption, account, field = 'caption') {
  if (typeof caption !== 'string') {
    throw new ValidationError(`the ${field} has to be text`);
  }
  const normalised = caption.replace(/\r\n/g, '\n').trim();
  if (normalised === '') {
    throw new ValidationError(`the ${field} is empty`);
  }
  if (normalised.includes('\u0000')) {
    throw new ValidationError(`the ${field} contains a null byte`);
  }
  const limit = account.max_caption ?? DEFAULT_MAX_CAPTION;
  if (normalised.length > limit) {
    throw new ValidationError(`the ${field} is ${normalised.length} characters, over the ${limit} this account allows`);
  }
  return normalised;
}

export async function ingestPostImage(dataDir, input) {
  if (typeof input.image_path === 'string' && input.image_path.trim() !== '') {
    return ingestImage(dataDir, input.image_path);
  }
  if (typeof input.image_base64 === 'string' && input.image_base64.trim() !== '') {
    const bytes = Buffer.from(input.image_base64, 'base64');
    return ingestImageBytes(dataDir, bytes, 'the uploaded image');
  }
  throw new ValidationError('a draft needs an image_path or an image_base64');
}

export async function createPost(store, config, input, { now = new Date(), dataDir } = {}) {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError('a draft has to be an object');
  }
  if (typeof input.account !== 'string' || input.account.trim() === '') {
    throw new ValidationError('a draft needs an account');
  }
  const account = findAccount(config, input.account.trim());
  const caption = checkCaption(input.caption, account);
  const firstComment = input.first_comment === undefined || input.first_comment === null ? null : checkCaption(input.first_comment, account, 'first comment');
  const scheduledAt = input.scheduled_at instanceof Date ? input.scheduled_at : parseWib(input.scheduled_at);
  const image = await ingestPostImage(dataDir, input);
  const stamp = now.toISOString();
  const post = {
    id: newId('post', now),
    account: account.id,
    platform: account.platform,
    caption,
    first_comment: firstComment,
    image,
    scheduled_at: scheduledAt.toISOString(),
    scheduled_wib: toWibStamp(scheduledAt),
    state: 'drafted',
    delivery: null,
    published_at: null,
    confirmed_at: null,
    late: false,
    approval_id: null,
    created_at: stamp,
    updated_at: stamp,
    history: [{ at: stamp, from: null, to: 'drafted', reason: 'drafted' }],
  };
  store.putPost(post);
  store.record({ at: stamp, type: 'drafted', post_id: post.id, detail: { account: post.account, scheduled_wib: post.scheduled_wib } });
  return post;
}

export function reschedule(post, when, { now, reason }) {
  const stamp = now.toISOString();
  post.history.push({
    at: stamp,
    from: post.state,
    to: post.state,
    reason,
    scheduled_at_from: post.scheduled_at,
    scheduled_at_to: when.toISOString(),
  });
  post.scheduled_at = when.toISOString();
  post.scheduled_wib = toWibStamp(when);
  post.updated_at = stamp;
  return post;
}
