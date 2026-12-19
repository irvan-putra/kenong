// The HTTP face of the queue: the approval page, the read-only due summary, and
// the API a script or a chat adapter talks to. The API is token-only; the page
// has its own key in its path, so the two secrets never share a job.

import { timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { approveBatch, handleReply } from './approval.js';
import { readBlob } from './blobs.js';
import { dueSummary } from './due.js';
import { ConfigError, KenongError, NotFoundError, ValidationError } from './errors.js';
import { renderApprovalPage } from './page.js';
import { createPost } from './post.js';
import { summarise } from './render.js';
import { tick } from './scheduler.js';
import { nextSlotAfter } from './time.js';

const MAX_BODY_BYTES = 30 * 1024 * 1024;

const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`${body}\n`);
}

function sendText(response, status, text) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`${text}\n`);
}

export async function readJson(request) {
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
  const raw = Buffer.concat(chunks).toString('utf8');
  const type = String(request.headers['content-type'] ?? '');
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try {
    return JSON.parse(raw);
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

// The page posts the same three answers, so it goes through the same gate.
function pageActionText(body) {
  if (typeof body.post_id !== 'string' || body.post_id.trim() === '') {
    throw new ValidationError('an action needs a post_id');
  }
  return replyTextFrom(body);
}

function keyMatches(supplied, expected) {
  const left = Buffer.from(String(supplied ?? ''));
  const right = Buffer.from(String(expected));
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * The HTTP server: the page, the due summary, the API and the images.
 * @param {{store: any, config: any, transport: any, publisher: any, token: string|null, pageKey?: string|null, dataDir: string, log?: (line: string) => void}} o
 * @returns {import('node:http').Server} the server, not yet listening
 */
export function createKenongServer({ store, config, transport, publisher, token, pageKey = null, dataDir, log = () => {} }) {
  const quietTransport = { name: 'page', send: async () => ({ messageId: null }) };
  const pagePath = pageKey ? `/approve/${encodeURIComponent(pageKey)}/` : null;
  const pageUrl = pageKey && config.public_url ? `${config.public_url.replace(/\/+$/, '')}${pagePath}` : null;

  const server = createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://kenong.local');
      const parts = url.pathname.split('/').filter((part) => part !== '');

      if (request.method === 'GET' && url.pathname === '/api/health') {
        const counts = {};
        for (const post of store.posts()) {
          counts[post.state] = (counts[post.state] ?? 0) + 1;
        }
        sendJson(response, 200, { ok: true, posts: store.posts().length, states: counts, page: Boolean(pageKey) });
        return;
      }

      // Instagram fetches the image itself, so the bytes need an address with no
      // bearer token. The name is the content hash: unguessable, and the same
      // image is going public on the account anyway.
      if (request.method === 'GET' && parts[0] === 'media' && parts[1] && parts.length === 2) {
        const bytes = await readBlob(`${dataDir}/blobs`, parts[1]);
        response.writeHead(200, {
          'content-type': parts[1].endsWith('.png') ? 'image/png' : 'image/jpeg',
          'content-length': bytes.length,
          'cache-control': 'public, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        });
        response.end(bytes);
        return;
      }

      if (parts[0] === 'approve') {
        if (!pageKey || !keyMatches(parts[1], pageKey)) {
          sendText(response, 404, 'not found');
          return;
        }
        const rest = parts.slice(2);
        if (request.method === 'GET' && rest.length === 0) {
          if (!url.pathname.endsWith('/')) {
            response.writeHead(302, { location: pagePath, 'cache-control': 'no-store' });
            response.end();
            return;
          }
          const html = await renderApprovalPage({ store, config, pageKey, dataDir, now: new Date() });
          response.writeHead(200, { ...PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' });
          response.end(html);
          return;
        }
        if (request.method === 'GET' && rest[0] === 'image' && rest[1] && rest.length === 2) {
          const bytes = await readBlob(`${dataDir}/blobs`, rest[1]);
          response.writeHead(200, {
            'content-type': rest[1].endsWith('.png') ? 'image/png' : 'image/jpeg',
            'content-length': bytes.length,
            'cache-control': 'private, max-age=600',
            'x-content-type-options': 'nosniff',
          });
          response.end(bytes);
          return;
        }
        if (request.method === 'POST' && rest[0] === 'action' && rest.length === 1) {
          const body = await readJson(request);
          const text = pageActionText(body);
          const result = await store.mutate(() =>
            handleReply({
              store,
              config,
              transport: quietTransport,
              publisher,
              postId: body.post_id,
              text,
              now: new Date(),
            }),
          );
          sendJson(response, 200, { ok: true, action: result.action, state: result.post.state });
          return;
        }
        sendText(response, 404, 'not found');
        return;
      }

      if (token) {
        const header = request.headers.authorization ?? '';
        if (header !== `Bearer ${token}`) {
          sendJson(response, 401, { error: 'unauthorized' });
          return;
        }
      }

      if (request.method === 'GET' && url.pathname === '/api/due') {
        sendJson(response, 200, dueSummary({ store, config, pagePath, pageUrl, now: new Date() }));
        return;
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
        const result = await store.mutate(() => approveBatch({ store, ids: body.ids, now: new Date() }));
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

export function assertServerReady({ token, allowInsecure = false, pageKey = null, pageDisabled = false }) {
  if (!token && !allowInsecure) {
    throw new KenongError('refusing to start without a token: set KENONG_TOKEN, or pass --insecure for a local run on your own machine');
  }
  if (!pageKey && !pageDisabled) {
    throw new KenongError('refusing to start without KENONG_PAGE_KEY: the approval page needs its own key, or pass --no-page to run the API only');
  }
  if (pageKey && String(pageKey).length < 24) {
    throw new KenongError('KENONG_PAGE_KEY has to be at least 24 characters, because it travels in the page URL');
  }
}
