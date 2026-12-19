// The four adapters, against recorded responses. No live platform, no real token:
// the credential values here are obvious placeholders and the URLs are asserted
// so a change in the shape of a call shows up as a failing test.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorForResponse } from '../src/platforms/errors.js';
import { createPost } from '../src/post.js';
import { createInstagramPublisher } from '../src/platforms/instagram.js';
import { createLinkedInPublisher } from '../src/platforms/linkedin.js';
import { createTelegramPublisher } from '../src/platforms/telegram.js';
import { createYouTubePublisher } from '../src/platforms/youtube.js';
import { makeEnv, testConfig } from './helpers.js';
import { FIXTURES, mockFetch } from './mock-fetch.js';

const env = {
  KENONG_INSTAGRAM_TOKEN: 'test-instagram-token',
  KENONG_INSTAGRAM_USER_ID: '17841400000000000',
  KENONG_TELEGRAM_BOT_TOKEN: 'test-bot-token',
  KENONG_TELEGRAM_CHAT_ID: '@pythonid',
  KENONG_LINKEDIN_TOKEN: 'test-linkedin-token',
  KENONG_LINKEDIN_PERSON_ID: 'abc123person',
  KENONG_YOUTUBE_TOKEN: 'test-youtube-token',
};

// A real queued post, so the image really is on disk for the adapters that upload
// bytes rather than point at a URL.
async function post(overrides = {}) {
  const environment = await makeEnv();
  const created = await createPost(
    environment.store,
    environment.config,
    {
      account: 'buildclub.indo',
      caption: 'BlockX is three feed posts and a story.',
      scheduled_at: '2026-12-20T19:30',
      image_path: environment.imagePath,
    },
    { now: environment.clock.now(), dataDir: environment.dataDir },
  );
  return { environment, post: { ...created, state: 'approved', ...overrides } };
}

function config(extra = {}) {
  return testConfig({ public_url: 'https://kenong.example', ...extra });
}

test('Instagram creates a container, waits for it and publishes it', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: FIXTURES.instagramFinished }, { body: FIXTURES.instagramPublished }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {} });
  const outcome = await adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir });
  assert.deepEqual(outcome, { delivery: 'instagram', platform_post_id: '17912345678901234', messageId: null });
  assert.equal(fetchImpl.calls.length, 3);
  assert.match(fetchImpl.calls[0].url, /\/v23\.0\/17841400000000000\/media$/);
  assert.equal(fetchImpl.calls[0].options.headers.authorization, 'Bearer test-instagram-token');
  const body = new URLSearchParams(fetchImpl.calls[0].options.body);
  assert.equal(body.get('image_url'), `https://kenong.example/media/${thePost.image.path.replace('blobs/', '')}`);
  assert.equal(body.get('caption'), 'BlockX is three feed posts and a story.');
  assert.match(fetchImpl.calls[1].url, /fields=status_code,status$/);
  assert.match(fetchImpl.calls[2].url, /media_publish$/);
  assert.equal(new URLSearchParams(fetchImpl.calls[2].options.body).get('creation_id'), '17889612345678901');
});

test('Instagram says so when the container ends in ERROR', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: FIXTURES.instagramContainerError }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {} });
  await assert.rejects(() => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /ended as ERROR/);
});

test('an expired Instagram token is an auth failure with the platform code', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ status: 400, body: FIXTURES.instagramExpiredToken }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {} });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformAuthError');
      assert.equal(error.platform, 'instagram');
      assert.equal(error.code, 190);
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test('an adapter refuses to be built without its credential', () => {
  assert.throws(() => createInstagramPublisher({ env: {}, fetchImpl: async () => {} }), /KENONG_INSTAGRAM_TOKEN/);
  assert.throws(() => createTelegramPublisher({ env: { KENONG_TELEGRAM_BOT_TOKEN: 'x' }, fetchImpl: async () => {} }), /KENONG_TELEGRAM_CHAT_ID/);
  assert.throws(() => createLinkedInPublisher({ env: {}, fetchImpl: async () => {} }), /KENONG_LINKEDIN_TOKEN/);
  assert.throws(() => createYouTubePublisher({ env: {}, fetchImpl: async () => {} }), /KENONG_YOUTUBE_TOKEN/);
});

test('a PNG is refused by the Instagram adapter before any call', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {} });
  await assert.rejects(
    () =>
      adapter.publish({
        post: { ...thePost, image: { ...thePost.image, mime: 'image/png', path: thePost.image.path.replace('.jpg', '.png') } },
        config: config(),
        dataDir: environment.dataDir,
      }),
    /publishes JPEG images and this one is image\/png/,
  );
  assert.equal(fetchImpl.calls.length, 0);
});

test('Instagram needs public_url, because the platform fetches the image itself', async () => {
  const { environment, post: thePost } = await post();
  const adapter = createInstagramPublisher({ env, fetchImpl: async () => {}, sleep: async () => {} });
  await assert.rejects(() => adapter.publish({ post: thePost, config: testConfig(), dataDir: environment.dataDir }), /needs public_url/);
});

test('Telegram sends the image bytes and the caption in one call', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram' });
  const fetchImpl = mockFetch([{ body: FIXTURES.telegramSent }]);
  const adapter = createTelegramPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  const outcome = await adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir });
  assert.deepEqual(outcome, { delivery: 'telegram', platform_post_id: '42', messageId: null });
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/bottest-bot-token\/sendPhoto$/);
  const form = fetchImpl.calls[0].options.body;
  assert.equal(form.get('chat_id'), '@pythonid');
  assert.equal(form.get('caption'), thePost.caption);
  assert.ok(form.get('photo') instanceof Blob);
});

test('a Telegram caption over the limit is refused before the call', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram', caption: 'x'.repeat(1025) });
  const fetchImpl = mockFetch([{ body: FIXTURES.telegramSent }]);
  const adapter = createTelegramPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  await assert.rejects(() => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /holds 1024 characters/);
  assert.equal(fetchImpl.calls.length, 0);
});

test('a Telegram rate limit carries the retry delay', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram' });
  const fetchImpl = mockFetch([{ status: 429, body: FIXTURES.telegramRateLimited, headers: { 'retry-after': '30' } }]);
  const adapter = createTelegramPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformRateLimitError');
      assert.equal(error.retryable, true);
      assert.equal(error.retryAfterSeconds, 30);
      return true;
    },
  );
});

test('LinkedIn uploads the image, then posts, and reports the post urn', async () => {
  const { environment, post: thePost } = await post({ platform: 'linkedin' });
  const fetchImpl = mockFetch([{ body: FIXTURES.linkedInUpload }, { body: null }, { body: null, headers: { 'x-restli-id': 'urn:li:share:7000000000000000000' } }]);
  const adapter = createLinkedInPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  const outcome = await adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir });
  assert.equal(outcome.delivery, 'linkedin');
  assert.equal(outcome.platform_post_id, 'urn:li:share:7000000000000000000');
  assert.equal(fetchImpl.calls.length, 3);
  assert.match(fetchImpl.calls[0].url, /\/rest\/images\?action=initializeUpload$/);
  assert.equal(fetchImpl.calls[0].options.headers['linkedin-version'], '202512');
  assert.equal(fetchImpl.calls[1].url, FIXTURES.linkedInUpload.value.uploadUrl);
  assert.equal(fetchImpl.calls[1].options.method, 'PUT');
  const body = JSON.parse(fetchImpl.calls[2].options.body);
  assert.equal(body.author, 'urn:li:person:abc123person');
  assert.equal(body.commentary, thePost.caption);
  assert.equal(body.content.media.id, 'urn:li:image:C5abc');
});

test('a LinkedIn call without the scope is a scope failure, not a broken token', async () => {
  const { environment, post: thePost } = await post({ platform: 'linkedin' });
  const fetchImpl = mockFetch([{ status: 403, body: FIXTURES.linkedInNoScope }]);
  const adapter = createLinkedInPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformScopeError');
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test('YouTube asks for an upload url, then sends the bytes to it', async () => {
  const { environment, post: thePost } = await post({ platform: 'youtube' });
  const fetchImpl = mockFetch([{ body: null, headers: { location: 'https://upload.youtube.example/session/1' } }, { body: FIXTURES.youTubeVideo }]);
  const adapter = createYouTubePublisher({ env, fetchImpl, dataDir: environment.dataDir });
  const outcome = await adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir });
  assert.deepEqual(outcome, { delivery: 'youtube', platform_post_id: 'abc123VIDEO', messageId: null });
  assert.match(fetchImpl.calls[0].url, /uploadType=resumable&part=snippet,status$/);
  const metadata = JSON.parse(fetchImpl.calls[0].options.body);
  assert.equal(metadata.snippet.title, 'BlockX is three feed posts and a story.');
  assert.equal(metadata.snippet.description, thePost.caption);
  assert.equal(metadata.status.privacyStatus, 'public');
  assert.equal(fetchImpl.calls[1].url, 'https://upload.youtube.example/session/1');
  assert.equal(fetchImpl.calls[1].options.method, 'PUT');
});

test('a YouTube quota is a rate limit that will not fix itself', async () => {
  const { environment, post: thePost } = await post({ platform: 'youtube' });
  const fetchImpl = mockFetch([{ status: 403, body: FIXTURES.youTubeQuota }]);
  const adapter = createYouTubePublisher({ env, fetchImpl, dataDir: environment.dataDir });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformRateLimitError');
      assert.equal(error.code, 'quotaExceeded');
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test('an account privacy setting reaches the YouTube call', async () => {
  const { environment, post: thePost } = await post({ platform: 'youtube' });
  const fetchImpl = mockFetch([{ body: null, headers: { location: 'https://upload.youtube.example/session/2' } }, { body: FIXTURES.youTubeVideo }]);
  const adapter = createYouTubePublisher({ env, fetchImpl, dataDir: environment.dataDir });
  const withPrivacy = config({ accounts: [{ id: 'buildclub.indo', platform: 'youtube', privacy: 'unlisted' }] });
  await adapter.publish({ post: thePost, config: withPrivacy, dataDir: environment.dataDir });
  assert.equal(JSON.parse(fetchImpl.calls[0].options.body).status.privacyStatus, 'unlisted');
});

test('a response is classified into one of the failures the queue records', () => {
  const response = (status, headers = {}) => ({ status, headers: { get: (name) => headers[name] ?? null } });
  assert.equal(errorForResponse('x', response(401), {}).name, 'PlatformAuthError');
  assert.equal(errorForResponse('x', response(403), {}).name, 'PlatformScopeError');
  assert.equal(errorForResponse('x', response(403), { error: { errors: [{ reason: 'quotaExceeded' }] } }).retryable, false);
  assert.equal(errorForResponse('x', response(429), {}).name, 'PlatformRateLimitError');
  assert.equal(errorForResponse('x', response(429, { 'retry-after': '12' }), {}).retryAfterSeconds, 12);
  assert.equal(errorForResponse('x', response(503), {}).retryable, true);
  assert.equal(errorForResponse('x', response(422), {}).name, 'PlatformRejectedError');
  assert.equal(errorForResponse('x', response(400), { error: 'invalid_grant' }).name, 'PlatformAuthError');
  assert.equal(errorForResponse('x', response(400), { error: { message: 'nope' } }).name, 'PlatformRequestError');
  assert.match(errorForResponse('x', response(500), {}, 'boom').message, /not answering properly/);
});

test('a network failure is an unavailable platform, not a crash', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram' });
  const fetchImpl = mockFetch([
    () => {
      throw new Error('getaddrinfo ENOTFOUND api.telegram.org');
    },
  ]);
  const adapter = createTelegramPublisher({ env, fetchImpl, dataDir: environment.dataDir });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformUnavailableError');
      assert.equal(error.retryable, true);
      return true;
    },
  );
});

test('an adapter that gets an answer it cannot read still fails in the same shape', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram' });
  const cutOff = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => {
      throw new Error('the body was cut off');
    },
  });
  const adapter = createTelegramPublisher({ env, fetchImpl: cutOff, dataDir: environment.dataDir });
  await assert.rejects(() => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /answered without a message/);
  const notJson = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => 'not json at all' });
  const other = createTelegramPublisher({ env, fetchImpl: notJson, dataDir: environment.dataDir });
  await assert.rejects(() => other.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /answered without a message/);
});

test('an Instagram container that never finishes is an unavailable platform', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: { status_code: 'IN_PROGRESS' } }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {}, pollAttempts: 3 });
  await assert.rejects(
    () => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }),
    (error) => {
      assert.equal(error.name, 'PlatformUnavailableError');
      assert.equal(error.retryable, true);
      return true;
    },
  );
});

test('an answer without the id it promised is a request failure, not a false success', async () => {
  const { environment, post: thePost } = await post();
  const noContainerId = createInstagramPublisher({ env, fetchImpl: mockFetch([{ body: {} }]), sleep: async () => {} });
  await assert.rejects(() => noContainerId.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /without an id/);
  const noMediaId = createInstagramPublisher({
    env,
    fetchImpl: mockFetch([{ body: FIXTURES.instagramContainer }, { body: FIXTURES.instagramFinished }, { body: {} }]),
    sleep: async () => {},
  });
  await assert.rejects(() => noMediaId.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /without a media id/);

  const linkedInNoUpload = createLinkedInPublisher({ env, fetchImpl: mockFetch([{ body: {} }]), dataDir: environment.dataDir });
  await assert.rejects(() => linkedInNoUpload.publish({ post: { ...thePost, platform: 'linkedin' }, config: config(), dataDir: environment.dataDir }), /did not come back with a url and an image id/);
  const linkedInNoUrn = createLinkedInPublisher({
    env,
    fetchImpl: mockFetch([{ body: FIXTURES.linkedInUpload }, { body: null }, { body: null }]),
    dataDir: environment.dataDir,
  });
  await assert.rejects(() => linkedInNoUrn.publish({ post: { ...thePost, platform: 'linkedin' }, config: config(), dataDir: environment.dataDir }), /without an id in the x-restli-id header/);

  const youTubeNoLocation = createYouTubePublisher({ env, fetchImpl: mockFetch([{ body: null }]), dataDir: environment.dataDir });
  await assert.rejects(() => youTubeNoLocation.publish({ post: { ...thePost, platform: 'youtube' }, config: config(), dataDir: environment.dataDir }), /with a location to send the bytes to/);
  const youTubeNoId = createYouTubePublisher({
    env,
    fetchImpl: mockFetch([{ body: null, headers: { location: 'https://upload.example/1' } }, { body: {} }]),
    dataDir: environment.dataDir,
  });
  await assert.rejects(() => youTubeNoId.publish({ post: { ...thePost, platform: 'youtube' }, config: config(), dataDir: environment.dataDir }), /without a video id/);
});

test('the caption limits each platform sets are enforced before any call', async () => {
  const { environment, post: thePost } = await post({ platform: 'linkedin', caption: 'y'.repeat(3001) });
  const linkedIn = createLinkedInPublisher({ env, fetchImpl: mockFetch([{ body: FIXTURES.linkedInUpload }]), dataDir: environment.dataDir });
  await assert.rejects(() => linkedIn.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /holds 3000 characters/);
  const youTube = createYouTubePublisher({ env, fetchImpl: mockFetch([{ body: null }]), dataDir: environment.dataDir });
  await assert.rejects(
    () =>
      youTube.publish({
        post: { ...thePost, platform: 'youtube', caption: 'z'.repeat(5001) },
        config: config(),
        dataDir: environment.dataDir,
      }),
    /holds 5000 characters/,
  );
});

test('a privacy setting the config does not accept never reaches an adapter', () => {
  assert.throws(() => testConfig({ accounts: [{ id: 'buildclub.indo', platform: 'youtube', privacy: 'secret' }] }), /has privacy "secret"/);
});

test('Telegram answering ok false without a code is still a request failure', async () => {
  const { environment, post: thePost } = await post({ platform: 'telegram' });
  const adapter = createTelegramPublisher({ env, fetchImpl: mockFetch([{ body: { ok: false } }]), dataDir: environment.dataDir });
  await assert.rejects(() => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /answered without a message/);
});

test('a YouTube title comes from the first line that says something', async () => {
  const env = await makeEnv();
  const post = await createPost(
    env.store,
    env.config,
    { account: 'buildclub.indo', caption: '\n   \nThe real first line\nsecond', scheduled_at: '2026-12-12T19:30', image_path: env.imagePath },
    { now: env.clock.now(), dataDir: env.dataDir },
  );
  const fetchImpl = mockFetch([{ body: null, headers: { location: 'https://upload.youtube.example/session/3' } }, { body: FIXTURES.youTubeVideo }]);
  const publisher = createYouTubePublisher({ env: { KENONG_YOUTUBE_TOKEN: 'token' }, fetchImpl, dataDir: env.dataDir });
  await publisher.publish({ post, config: env.config });
  assert.match(fetchImpl.calls[0].options.body, /The real first line/);
});

test('an error answer with no response and no message still classifies', () => {
  const error = errorForResponse('telegram', undefined, { error: { errors: [{ reason: 'quotaExceeded' }] } });
  assert.equal(error.platform, 'telegram');
  assert.equal(error.code, 'quotaExceeded');
  assert.equal(error.status, 0);
});

test('an Instagram container that ends in ERROR without a message still says which code it was', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: { status_code: 'ERROR' } }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, sleep: async () => {} });
  await assert.rejects(() => adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir }), /ended as ERROR$/);
});

test('a container still processing is waited for, with the real sleep and a short interval', async () => {
  const { environment, post: thePost } = await post();
  const fetchImpl = mockFetch([{ body: FIXTURES.instagramContainer }, { body: { status_code: 'IN_PROGRESS' } }, { body: FIXTURES.instagramFinished }, { body: FIXTURES.instagramPublished }]);
  const adapter = createInstagramPublisher({ env, fetchImpl, pollIntervalMs: 1 });
  const outcome = await adapter.publish({ post: thePost, config: config(), dataDir: environment.dataDir });
  assert.equal(outcome.platform_post_id, '17912345678901234');
});

test('an error answer whose list of reasons is empty still classifies', () => {
  const error = errorForResponse('x', { status: 403, headers: { get: () => null } }, { error: { errors: [] } });
  assert.equal(error.name, 'PlatformScopeError');
  assert.equal(error.code, null);
});
