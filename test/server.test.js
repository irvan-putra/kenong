import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { assertServerReady, createKenongServer } from '../src/server.js';
import { toWibStamp } from '../src/time.js';
import { makeEnv, jpegBytes } from './helpers.js';

const TOKEN = 'test-token';

async function startServer(env, token = TOKEN) {
  const server = createKenongServer({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    token,
    dataDir: env.dataDir,
    log: () => {},
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    close: () =>
      new Promise((done) => {
        server.close(done);
      }),
  };
}

function auth(token = TOKEN) {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

async function postJson(base, path, body, headers = auth()) {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

const draft = (overrides = {}) => ({
  account: 'buildclub.indo',
  caption: 'A post for the queue.',
  scheduled_at: '2026-12-20T19:30',
  image_base64: jpegBytes().toString('base64'),
  ...overrides,
});

test('health answers without a token, everything else needs one', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const health = await fetch(`${server.base}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const refused = await fetch(`${server.base}/api/posts`);
    assert.equal(refused.status, 401);
    const wrongToken = await fetch(`${server.base}/api/posts`, { headers: auth('nope') });
    assert.equal(wrongToken.status, 401);
  } finally {
    await server.close();
  }
});

test('a draft can be created, listed, read and answered over HTTP', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft());
    assert.equal(created.status, 201);
    const postId = created.body.post.id;
    assert.equal(created.body.post.state, 'drafted');

    const list = await fetch(`${server.base}/api/posts`, { headers: auth() });
    const listed = await list.json();
    assert.equal(listed.posts.length, 1);
    assert.equal(listed.posts[0].id, postId);
    assert.match(listed.posts[0].summary, /buildclub\.indo/);

    const one = await fetch(`${server.base}/api/posts/${postId}`, { headers: auth() });
    const detail = await one.json();
    assert.equal(detail.post.id, postId);
    assert.ok(detail.events.length >= 1);

    const approved = await postJson(server.base, `/api/posts/${postId}/reply`, { text: 'approve' });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.action, 'approve');
    assert.equal(approved.body.state, 'approved');
  } finally {
    await server.close();
  }
});

test('a reply can be an action instead of text', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft());
    const postId = created.body.post.id;
    const edited = await postJson(server.base, `/api/posts/${postId}/reply`, { action: 'edit', caption: 'New words.' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.action, 'edit');
    const skipped = await postJson(server.base, `/api/posts/${postId}/reply`, { action: 'skip' });
    assert.equal(skipped.body.state, 'skipped');
  } finally {
    await server.close();
  }
});

test('a batch approval and a manual tick both answer with what happened', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const first = await postJson(server.base, '/api/posts', draft());
    const second = await postJson(server.base, '/api/posts', draft({ caption: 'Another one.' }));
    const batch = await postJson(server.base, '/api/approve-batch', { ids: [first.body.post.id, second.body.post.id] });
    assert.equal(batch.status, 200);
    assert.equal(batch.body.approved.length, 2);
    const ticked = await postJson(server.base, '/api/tick', {});
    assert.equal(ticked.status, 200);
    assert.ok(Array.isArray(ticked.body.actions));
  } finally {
    await server.close();
  }
});

test('a stored image is served back byte for byte', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft());
    const path = created.body.post.image.path;
    const name = path.replace('blobs/', '');
    const response = await fetch(`${server.base}/api/blobs/${name}`, { headers: auth() });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(bytes, jpegBytes());
    const traversal = await fetch(`${server.base}/api/blobs/..%2Fstate.json`, { headers: auth() });
    assert.equal(traversal.status, 400);
  } finally {
    await server.close();
  }
});

test('bad requests come back as plain errors', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const brokenJson = await fetch(`${server.base}/api/posts`, {
      method: 'POST',
      headers: auth(),
      body: '{not json',
    });
    assert.equal(brokenJson.status, 400);
    const badAccount = await postJson(server.base, '/api/posts', draft({ account: 'nobody' }));
    assert.equal(badAccount.status, 400);
    assert.match(badAccount.body.error, /no account called/);
    const noIds = await postJson(server.base, '/api/approve-batch', { ids: [] });
    assert.equal(noIds.status, 400);
    const noSuchPost = await postJson(server.base, '/api/posts/post-nope/reply', { text: 'approve' });
    assert.equal(noSuchPost.status, 404);
    const noRoute = await fetch(`${server.base}/api/nothing`, { headers: auth() });
    assert.equal(noRoute.status, 404);
  } finally {
    await server.close();
  }
});

test('an empty body and an unknown action are explained', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const empty = await fetch(`${server.base}/api/posts`, { method: 'POST', headers: auth() });
    assert.equal(empty.status, 400);
    const created = await postJson(server.base, '/api/posts', draft());
    const badAction = await postJson(server.base, `/api/posts/${created.body.post.id}/reply`, { action: 'teleport' });
    assert.equal(badAction.status, 400);
    assert.match(badAction.body.error, /send text, or an action/);
    const editWithoutCaption = await postJson(server.base, `/api/posts/${created.body.post.id}/reply`, { action: 'edit' });
    assert.equal(editWithoutCaption.status, 400);
  } finally {
    await server.close();
  }
});

test('a transport failure during a tick comes back as a server error', async () => {
  const env = await makeEnv();
  const brokenTransport = {
    name: 'broken',
    send: async () => {
      throw new Error('down');
    },
  };
  const server = createKenongServer({
    store: env.store,
    config: env.config,
    transport: brokenTransport,
    publisher: env.publisher,
    token: TOKEN,
    dataDir: env.dataDir,
    log: () => {},
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const soon = toWibStamp(new Date(Date.now() + 30 * 60000));
    const created = await postJson(base, '/api/posts', draft({ scheduled_at: soon }));
    assert.equal(created.status, 500);
    const ticked = await postJson(base, '/api/tick', {});
    assert.equal(ticked.status, 500);
    assert.match(ticked.body.error, /down/);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('the server refuses to start without a token unless told otherwise', () => {
  assert.throws(() => assertServerReady({ token: null }), /refusing to start without a token/);
  assert.doesNotThrow(() => assertServerReady({ token: null, allowInsecure: true }));
  assert.doesNotThrow(() => assertServerReady({ token: 'set' }));
});

test('slots answers with the next slot in WIB', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const response = await fetch(`${server.base}/api/slots`, { headers: auth() });
    const body = await response.json();
    assert.deepEqual(body.slots, ['19:30']);
    assert.equal(body.timezone, 'Asia/Jakarta');
    assert.ok(new Date(body.next).getTime() > Date.now());
  } finally {
    await server.close();
  }
});
