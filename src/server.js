// The HTTP face of the queue: what a chat adapter, a script or a phone browser
// talks to. Small on purpose, with the token checked before anything mutates.

import { createServer as createHttpServer } from 'node:http';
import { readBlob } from './blobs.js';
import { approveBatch, handleReply } from './approval.js';
import { ConfigError, KenongError, NotFoundError, ValidationError } from './errors.js';
import { createPost } from './post.js';
import { tick } from './scheduler.js';
import { summarise } from './render.js';
import { nextSlotAfter } from './time.js';

const MAX_BODY_BYTES = 30 * 1024 * 1024;

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(`${body}\n`);
}

async function readJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new ValidationError('that request body is over 30 MB');
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw new ValidationError(`the request body is not valid JSON: ${error.message}`);
  }
}

function statusFor(error) {
  if (error instanceof NotFoundError) {
    return 404;
  }
  if (error instanceof ValidationError || error instanceof ConfigError) {
    return 400;
  }
  return 500;
}

function replyTextFrom(body) {
  if (typeof body.text === 'string') {
    return body.text;
  }
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  if (action === 'edit') {
    if (typeof body.caption !== 'string' || body.caption.trim() === '') {
      throw new ValidationError('an edit reply needs a caption');
    }
    return `edit ${body.caption}`;
  }
  if (['approve', 'skip', 'now', 'next', 'done'].includes(action)) {
    return action;
  }
  throw new ValidationError('send text, or an action of approve, edit, skip, now, next or done');
}

export function createKenongServer({ store, config, transport, publisher, token, dataDir, log = () => {} }) {
  const server = createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://kenong.local');
      const parts = url.pathname.split('/').filter((part) => part !== '');

      if (request.method === 'GET' && url.pathname === '/api/health') {
        const counts = {};
        for (const post of store.posts()) {
          counts[post.state] = (counts[post.state] ?? 0) + 1;
        }
        sendJson(response, 200, { ok: true, posts: store.posts().length, states: counts });
        return;
      }

      if (token) {
        const header = request.headers.authorization ?? '';
        if (header !== `Bearer ${token}`) {
          sendJson(response, 401, { error: 'unauthorized' });
          return;
        }
      }

      if (request.method === 'GET' && url.pathname === '/api/slots') {
        sendJson(response, 200, {
          slots: config.slots,
          timezone: config.timezone,
          next: nextSlotAfter(new Date(), config.slots).toISOString(),
        });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/posts') {
        const state = url.searchParams.get('state');
        const posts = store
          .posts()
          .filter((post) => !state || post.state === state)
          .sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at))
          .map((post) => ({
            id: post.id,
            account: post.account,
            platform: post.platform,
            state: post.state,
            scheduled_wib: post.scheduled_wib,
            scheduled_at: post.scheduled_at,
            characters: post.caption.length,
            delivery: post.delivery,
            summary: summarise(post),
          }));
        sendJson(response, 200, { posts });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/posts') {
        const body = await readJson(request);
        const post = await store.mutate(async () => {
          const created = await createPost(store, config, body, { now: new Date(), dataDir });
          await tick({ store, config, transport, publisher, now: new Date(), log });
          return created;
        });
        sendJson(response, 201, { post });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/approve-batch') {
        const body = await readJson(request);
        if (!Array.isArray(body.ids) || body.ids.length === 0) {
          throw new ValidationError('send ids, a list of post ids to approve');
        }
        const result = await store.mutate(() => approveBatch({ store, config, ids: body.ids, now: new Date() }));
        sendJson(response, 200, result);
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/tick') {
        const actions = await store.mutate(() => tick({ store, config, transport, publisher, now: new Date(), log }));
        sendJson(response, 200, { actions: actions.map((action) => ({ type: action.type, post_id: action.post_id })) });
        return;
      }

      if (parts[0] === 'api' && parts[1] === 'posts' && parts[2] && parts[3] === 'reply' && request.method === 'POST') {
        const body = await readJson(request);
        const text = replyTextFrom(body);
        const result = await store.mutate(() => handleReply({ store, config, transport, publisher, postId: parts[2], text, now: new Date() }));
        sendJson(response, 200, { action: result.action, state: result.post.state, scheduled_wib: result.post.scheduled_wib });
        return;
      }

      if (parts[0] === 'api' && parts[1] === 'posts' && parts[2] && parts.length === 3 && request.method === 'GET') {
        const post = store.getPost(parts[2]);
        sendJson(response, 200, { post, events: store.eventsFor(post.id) });
        return;
      }

      if (parts[0] === 'api' && parts[1] === 'blobs' && parts[2] && request.method === 'GET') {
        const bytes = await readBlob(`${dataDir}/blobs`, parts[2]);
        const type = parts[2].endsWith('.png') ? 'image/png' : 'image/jpeg';
        response.writeHead(200, { 'content-type': type, 'content-length': bytes.length });
        response.end(bytes);
        return;
      }

      sendJson(response, 404, { error: `no route for ${request.method} ${url.pathname}` });
    } catch (error) {
      const status = statusFor(error);
      if (status === 500) {
        log(`request failed: ${error.stack ?? error.message}`);
      }
      sendJson(response, status, { error: error.message });
    }
  });
  return server;
}

export function assertServerReady({ token, allowInsecure = false }) {
  if (!token && !allowInsecure) {
    throw new KenongError('refusing to start without a token: set KENONG_TOKEN, or pass --insecure for a local run on your own machine');
  }
}
