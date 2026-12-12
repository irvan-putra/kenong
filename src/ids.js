import { randomBytes } from 'node:crypto';

// Sortable-ish ids: the millisecond timestamp in base 36, then random hex, so two
// posts made in the same millisecond still differ.
export function newId(prefix, now = new Date()) {
  return `${prefix}-${now.getTime().toString(36)}${randomBytes(4).toString('hex')}`;
}
