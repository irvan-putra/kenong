// Platform adapters register here once they exist. Until then every post is a
// reminder, which is a first-class path rather than a fallback.

import { createReminderPublisher } from './reminder.js';

export function createPublisher() {
  return createReminderPublisher();
}
