// Instagram publishing: create a media container from a public image URL, wait
// for it to finish processing, then publish the container. Two calls plus the
// status check, as the platform's own documentation describes.

import { ConfigError } from '../errors.js';
import { PlatformRejectedError, PlatformRequestError, PlatformUnavailableError, requireEnv } from './errors.js';
import { requestJson } from './http.js';

export const GRAPH_VERSION = 'v23.0';

function imageUrlFor(config, post) {
  if (!config.public_url) {
    throw new ConfigError('publishing to Instagram needs public_url, because Instagram fetches the image itself');
  }
  const name = post.image.path.replace('blobs/', '');
  return `${config.public_url.replace(/\/+$/, '')}/media/${name}`;
}

export function createInstagramPublisher({
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  pollAttempts = 10,
  pollIntervalMs = 2000,
  apiBase = 'https://graph.instagram.com',
} = {}) {
  const token = requireEnv(env, 'KENONG_INSTAGRAM_TOKEN');
  const userId = requireEnv(env, 'KENONG_INSTAGRAM_USER_ID');
  const auth = { authorization: `Bearer ${token}` };
  const base = `${apiBase}/${GRAPH_VERSION}`;

  async function waitForContainer(containerId) {
    for (let attempt = 1; attempt <= pollAttempts; attempt += 1) {
      const status = await requestJson('instagram', fetchImpl, `${base}/${containerId}?fields=status_code,status`, { method: 'GET', headers: auth });
      if (status?.status_code === 'FINISHED') {
        return;
      }
      if (status?.status_code === 'ERROR' || status?.status_code === 'EXPIRED') {
        throw new PlatformRejectedError('instagram', `the image container ended as ${status.status_code}${status.status ? `: ${status.status}` : ''}`, {
          code: status.status_code,
        });
      }
      await sleep(pollIntervalMs);
    }
    throw new PlatformUnavailableError('instagram', 'the image container did not finish in time');
  }

  return {
    name: 'instagram',
    async publish({ post, config }) {
      if (post.image.mime !== 'image/jpeg') {
        throw new PlatformRejectedError('instagram', `this adapter publishes JPEG images and this one is ${post.image.mime}`, {
          code: 'unsupported_image_type',
        });
      }
      const container = await requestJson('instagram', fetchImpl, `${base}/${userId}/media`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ image_url: imageUrlFor(config, post), caption: post.caption }).toString(),
      });
      if (!container?.id) {
        throw new PlatformRequestError('instagram', 'the media container came back without an id');
      }
      await waitForContainer(container.id);
      const published = await requestJson('instagram', fetchImpl, `${base}/${userId}/media_publish`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ creation_id: container.id }).toString(),
      });
      if (!published?.id) {
        throw new PlatformRequestError('instagram', 'the publish call came back without a media id');
      }
      return { delivery: 'instagram', platform_post_id: published.id, messageId: null };
    },
  };
}
