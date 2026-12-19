// The reminder publisher: at the slot, send him everything needed to post by
// hand, then nudge once if he has not marked it done.

import { newId } from '../ids.js';
import { reminderMessage } from '../render.js';
import { addMinutes } from '../time.js';

export function createReminderPublisher() {
  return {
    name: 'reminder',
    /**
     * @param {{post: any, transport: any, config: any, now: Date, note?: string|null}} o
     * @returns {Promise<any>} what was delivered, and the reminder it created
     */
    async publish({ post, transport, config, now, note = null }) {
      const message = reminderMessage(post, {
        config,
        nudgeMinutes: config.nudge_after_minutes,
        now,
        missed: post.state === 'missed',
        note,
      });
      const sent = await transport.send(message);
      const reminder = {
        id: newId('reminder', now),
        post_id: post.id,
        sent_at: now.toISOString(),
        nudge_due_at: addMinutes(now, config.nudge_after_minutes).toISOString(),
        nudged_at: null,
        answered_at: null,
        message_id: sent?.messageId ?? null,
      };
      return { delivery: 'reminder', messageId: reminder.message_id, reminder, message };
    },
  };
}
