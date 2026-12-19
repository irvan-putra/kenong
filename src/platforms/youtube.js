// YouTube publishing: a resumable upload, which is two calls. The first asks for
// an upload URL with the video's metadata, the second sends the bytes to it.

import { readBlob } from '../blobs.js';
import { PlatformRejectedError, PlatformRequestError, requireEnv } from './errors.js';
import { request } from './http.js';

export const TITLE_LIMIT = 100;
export const DESCRIPTION_LIMIT = 5000;

function titleFor(post) {
  // The caption was checked before it was queued, so it always has a line that says something:
  // an empty caption never reaches a post.
  const firstLine = post.caption
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  return firstLine.slice(0, TITLE_LIMIT);
}

/** The adapter's inputs: the environment it reads its credential from, the fetch it posts with,
 * where the stored images are, and the API host (a test hands in its own).
 * @param {{env?: any, fetchImpl?: Function, dataDir?: string, apiBase?: string}} [options]
 * @returns {any} the publisher
 */
export function createYouTubePublisher({ env = process.env, fetchImpl = globalThis.fetch, dataDir, apiBase = 'https://www.googleapis.com' } = {}) {
  const token = requireEnv(env, 'KENONG_YOUTUBE_TOKEN');

  return {
    name: 'youtube',
    async publish({ post, config }) {
      const account = config.accounts.find((candidate) => candidate.id === post.account);
      // The config checks this value, so the adapter only has to read it.
      const privacyStatus = account?.privacy ?? 'public';
      if (post.caption.length > DESCRIPTION_LIMIT) {
        throw new PlatformRejectedError('youtube', `a YouTube description holds ${DESCRIPTION_LIMIT} characters and this one is ${post.caption.length}`, {
          code: 'description_too_long',
        });
      }
      const name = post.image.path.replace('blobs/', '');
      const bytes = await readBlob(`${dataDir}/blobs`, name);
      const init = await request('youtube', fetchImpl, `${apiBase}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-upload-content-type': post.image.mime,
          'x-upload-content-length': String(bytes.length),
        },
        body: JSON.stringify({
          snippet: { title: titleFor(post), description: post.caption },
          status: { privacyStatus },
        }),
      });
      const uploadUrl = init.response?.headers?.get?.('location');
      if (!uploadUrl) {
        throw new PlatformRequestError('youtube', 'the upload did not come back with a location to send the bytes to');
      }
      const uploaded = await request('youtube', fetchImpl, uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': post.image.mime },
        body: bytes,
      });
      const id = uploaded.body?.id;
      if (!id) {
        throw new PlatformRequestError('youtube', 'the upload finished without a video id');
      }
      return { delivery: 'youtube', platform_post_id: id, messageId: null };
    },
  };
}
