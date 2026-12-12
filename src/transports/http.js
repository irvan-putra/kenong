// The chat-agnostic transport: every message is POSTed to one URL, and whatever
// answers that URL is responsible for putting it in front of him and for posting
// his reply back to /api/posts/<id>/reply. This is the seam a chat adapter uses.

import { basename } from 'node:path';
import { ConfigError } from '../errors.js';

export function createHttpTransport(config, { fetchImpl = globalThis.fetch, token = process.env.KENONG_TOKEN } = {}) {
  const settings = config.transport ?? {};
  if (typeof settings.url !== 'string' || settings.url.trim() === '') {
    throw new ConfigError('the http transport needs transport.url');
  }
  let sent = 0;
  return {
    name: 'http',
    async send(message) {
      sent += 1;
      const body = {
        kind: message.kind,
        post_id: message.post_id,
        text: message.text,
        caption: message.caption ?? null,
        reply_hint: message.reply_hint ?? null,
        image: message.image ? { ...message.image, blob_url: `/api/blobs/${basename(message.image_path ?? '')}` } : null,
      };
      const response = await fetchImpl(settings.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(`the approval channel answered ${response.status}`);
      }
      let parsed = null;
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
      return { messageId: parsed?.message_id ?? `http-${sent}` };
    },
  };
}
