// LinkedIn member posting: register an image upload, send the bytes, then create
// the post that points at the image. Posts as the person, never as a company.

import { readBlob } from '../blobs.js';
import { PlatformRejectedError, PlatformRequestError, requireEnv } from './errors.js';
import { request, requestJson } from './http.js';

export const COMMENTARY_LIMIT = 3000;
export const LINKEDIN_VERSION = '202512';

/** The adapter's inputs: the environment it reads its credential from, the fetch it posts with,
 * where the stored images are, and the API host (a test hands in its own).
 * @param {{env?: any, fetchImpl?: Function, dataDir?: string, apiBase?: string}} [options]
 * @returns {any} the publisher
 */
export function createLinkedInPublisher({ env = process.env, fetchImpl = globalThis.fetch, dataDir, apiBase = 'https://api.linkedin.com' } = {}) {
  const token = requireEnv(env, 'KENONG_LINKEDIN_TOKEN');
  const personId = requireEnv(env, 'KENONG_LINKEDIN_PERSON_ID');
  const headers = {
    authorization: `Bearer ${token}`,
    'linkedin-version': LINKEDIN_VERSION,
    'x-restli-protocol-version': '2.0.0',
  };
  const owner = `urn:li:person:${personId}`;

  async function uploadImage(post) {
    const name = post.image.path.replace('blobs/', '');
    const bytes = await readBlob(`${dataDir}/blobs`, name);
    const init = await requestJson('linkedin', fetchImpl, `${apiBase}/rest/images?action=initializeUpload`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ initializeUploadRequest: { owner } }),
    });
    const uploadUrl = init?.value?.uploadUrl;
    const imageUrn = init?.value?.image;
    if (!uploadUrl || !imageUrn) {
      throw new PlatformRequestError('linkedin', 'the image upload did not come back with a url and an image id');
    }
    await request('linkedin', fetchImpl, uploadUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': post.image.mime },
      body: bytes,
    });
    return imageUrn;
  }

  return {
    name: 'linkedin',
    async publish({ post }) {
      if (post.caption.length > COMMENTARY_LIMIT) {
        throw new PlatformRejectedError('linkedin', `a LinkedIn post holds ${COMMENTARY_LIMIT} characters and this one is ${post.caption.length}`, {
          code: 'commentary_too_long',
        });
      }
      const imageUrn = await uploadImage(post);
      const created = await request('linkedin', fetchImpl, `${apiBase}/rest/posts`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          author: owner,
          commentary: post.caption,
          visibility: 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          content: { media: { id: imageUrn, title: post.caption.split('\n')[0].slice(0, 100) } },
          lifecycleState: 'PUBLISHED',
          isReshareDisabledByAuthor: false,
        }),
      });
      const postUrn = created.response?.headers?.get?.('x-restli-id') ?? null;
      if (!postUrn) {
        throw new PlatformRequestError('linkedin', 'the post was accepted without an id in the x-restli-id header');
      }
      return { delivery: 'linkedin', platform_post_id: postUrn, messageId: null };
    },
  };
}
