// The four states a post moves through, plus the two that end it. Every move is
// written into the post's own history with the time and the reason.

import { StateError } from './errors.js';

export const STATES = ['drafted', 'awaiting_approval', 'approved', 'late_choice', 'posted', 'missed', 'skipped'];

const ALLOWED = {
  drafted: ['awaiting_approval', 'approved', 'missed', 'skipped'],
  awaiting_approval: ['approved', 'missed', 'late_choice', 'skipped'],
  approved: ['posted', 'missed', 'late_choice', 'skipped'],
  late_choice: ['approved', 'posted', 'skipped'],
  posted: [],
  missed: ['late_choice', 'awaiting_approval', 'posted', 'skipped'],
  skipped: [],
};

export function canTransition(from, to) {
  return (ALLOWED[from] ?? []).includes(to);
}

/**
 * Move a post to another state, recording the move in the post's own history.
 * @param {any} post the post to move
 * @param {string} to the state it moves to
 * @param {{reason: string, now: Date}} move why, and when
 * @returns {any} the same post
 */
export function transition(post, to, { reason, now }) {
  if (!STATES.includes(to)) {
    throw new StateError(`"${to}" is not a Kenong state`);
  }
  if (post.state === to) {
    return post;
  }
  if (!canTransition(post.state, to)) {
    throw new StateError(`a post cannot go from ${post.state} to ${to}`);
  }
  post.history.push({ at: now.toISOString(), from: post.state, to, reason });
  post.state = to;
  post.updated_at = now.toISOString();
  return post;
}

export function isFinished(post) {
  return post.state === 'posted' || post.state === 'skipped';
}
