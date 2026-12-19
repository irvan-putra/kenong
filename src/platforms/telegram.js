// Telegram publishing: one sendPhoto call with the image bytes and the caption,
// to the chat or channel the bot was added to. No review, no scheduling, so this
// is the simplest adapter of the four.

import { readBlob } from '../blobs.js';
import { PlatformRejectedError, PlatformRequestError, requireEnv } from './errors.js';
import { requestJson } from './http.js';

export const CAPTION_LIMIT = 1024;

/** The adapter's inputs: the environment it reads its credential from, the fetch it posts with,
 * where the stored images are, and the API host (a test hands in its own).
 * @param {{env?: any, fetchImpl?: Function, dataDir?: string, apiBase?: string}} [options]
 * @returns {any} the publisher
 */
export function createTelegramPublisher({ env = process.env, fetchImpl = globalThis.fetch, dataDir, apiBase = 'https://api.telegram.org' } = {}) {
  const token = requireEnv(env, 'KENONG_TELEGRAM_BOT_TOKEN');
  const chatId = requireEnv(env, 'KENONG_TELEGRAM_CHAT_ID');

  return {
    name: 'telegram',
    async publish({ post }) {
      if (post.caption.length > CAPTION_LIMIT) {
        throw new PlatformRejectedError('telegram', `a Telegram caption holds ${CAPTION_LIMIT} characters and this one is ${post.caption.length}`, {
          code: 'caption_too_long',
        });
      }
      const name = post.image.path.replace('blobs/', '');
      const bytes = await readBlob(`${dataDir}/blobs`, name);
      const form = new FormData();
      form.set('chat_id', chatId);
      form.set('caption', post.caption);
      form.set('photo', new Blob([bytes], { type: post.image.mime }), name);
      const body = await requestJson('telegram', fetchImpl, `${apiBase}/bot${token}/sendPhoto`, { method: 'POST', body: form });
      if (!body?.ok || !body.result) {
        throw new PlatformRequestError('telegram', 'the sendPhoto call answered without a message');
      }
      return { delivery: 'telegram', platform_post_id: String(body.result.message_id), messageId: null };
    },
  };
}
