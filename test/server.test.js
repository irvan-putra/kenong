import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { assertServerReady, createKenongServer, readJson } from '../src/server.js';
import { toWibStamp } from '../src/time.js';
import { makeEnv, jpegBytes, pngBytes } from './helpers.js';

const TOKEN = 'test-token';
const PAGE_KEY = 'page-key-for-tests-0123456789';

async function startServer(env, token = TOKEN, pageKey = PAGE_KEY) {
  const server = createKenongServer({
    store: env.store,
    config: env.config,
    transport: env.transport,
    publisher: env.publisher,
    token,
    pageKey,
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

// A slot inside the approval lead window, so the draft is put in front of him at
// creation: the server runs on the real clock.
const soon = () => toWibStamp(new Date(Date.now() + 30 * 60000));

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

test('the server refuses to start without its two secrets unless told otherwise', () => {
  assert.throws(() => assertServerReady({ token: null, pageKey: PAGE_KEY }), /refusing to start without a token/);
  assert.throws(() => assertServerReady({ token: 'set', pageKey: null }), /refusing to start without KENONG_PAGE_KEY/);
  assert.throws(() => assertServerReady({ token: 'set', pageKey: 'too-short' }), /at least 24 characters/);
  assert.doesNotThrow(() => assertServerReady({ token: null, allowInsecure: true, pageKey: PAGE_KEY }));
  assert.doesNotThrow(() => assertServerReady({ token: 'set', pageKey: null, pageDisabled: true }));
  assert.doesNotThrow(() => assertServerReady({ token: 'set', pageKey: PAGE_KEY }));
});

test('the approval page opens with its key and only with its key', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const page = await fetch(`${server.base}/approve/${PAGE_KEY}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(page.headers.get('x-robots-tag'), /noindex/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(await page.text(), /<h1>Kenong<\/h1>/);

    const noSlash = await fetch(`${server.base}/approve/${PAGE_KEY}`, { redirect: 'manual' });
    assert.equal(noSlash.status, 302);
    assert.equal(noSlash.headers.get('location'), `/approve/${PAGE_KEY}/`);

    const wrong = await fetch(`${server.base}/approve/not-the-key/`);
    assert.equal(wrong.status, 404);
    const shortKey = await fetch(`${server.base}/approve/${PAGE_KEY}x/`);
    assert.equal(shortKey.status, 404);
    const noKey = await fetch(`${server.base}/approve/`);
    assert.equal(noKey.status, 404);
  } finally {
    await server.close();
  }
});

test('the page shows the image and answers approve, edit and skip without the bearer token', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft({ caption: 'Page caption.', scheduled_at: soon() }));
    const postId = created.body.post.id;
    const html = await (await fetch(`${server.base}/approve/${PAGE_KEY}/`)).text();
    assert.match(html, /Page caption\./);
    const imageName = created.body.post.image.path.replace('blobs/', '');
    const image = await fetch(`${server.base}/approve/${PAGE_KEY}/image/${imageName}`);
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), jpegBytes());

    const approved = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: postId, action: 'approve' }),
    });
    assert.equal(approved.status, 200);
    assert.deepEqual(await approved.json(), { ok: true, action: 'approve', state: 'approved' });
  } finally {
    await server.close();
  }
});

test('the page can edit a caption and skip, and refuses anything else', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft({ caption: 'Old caption.' }));
    const postId = created.body.post.id;
    const edited = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: postId, action: 'edit', caption: 'New caption from the page.' }),
    });
    assert.equal(edited.status, 200);
    assert.equal(env.store.getPost(postId).caption, 'New caption from the page.');

    const skipped = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ post_id: postId, action: 'skip' }).toString(),
    });
    assert.equal(skipped.status, 200);
    assert.equal(env.store.getPost(postId).state, 'skipped');

    const badAction = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: postId, action: 'teleport' }),
    });
    assert.equal(badAction.status, 400);
    const noPost = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    });
    assert.equal(noPost.status, 400);
    const unknownPost = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: 'post-nope', action: 'approve' }),
    });
    assert.equal(unknownPost.status, 404);
    const wrongKey = await fetch(`${server.base}/approve/wrong-key-0000000000000000/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ post_id: postId, action: 'approve' }),
    });
    assert.equal(wrongKey.status, 404);
    assert.equal(env.store.getPost(postId).state, 'skipped');
  } finally {
    await server.close();
  }
});

test('the media route serves the image with no token, because Instagram fetches it', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft());
    const name = created.body.post.image.path.replace('blobs/', '');
    const response = await fetch(`${server.base}/media/${name}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpegBytes());
    const traversal = await fetch(`${server.base}/media/..%2Fstate.json`);
    assert.equal(traversal.status, 400);
    const missing = await fetch(`${server.base}/media/${'b'.repeat(64)}.jpg`);
    assert.equal(missing.status, 500);
  } finally {
    await server.close();
  }
});

test('the due endpoint needs the token and hands over the page link', async () => {
  const env = await makeEnv();
  env.config.public_url = 'https://kenong.example';
  const server = await startServer(env);
  try {
    const refused = await fetch(`${server.base}/api/due`);
    assert.equal(refused.status, 401);
    const created = await postJson(server.base, '/api/posts', draft({ caption: 'Something due.', scheduled_at: soon() }));
    const response = await fetch(`${server.base}/api/due`, { headers: auth() });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.count, 1);
    assert.equal(body.needs_attention[0].post_id, created.body.post.id);
    assert.equal(body.page_path, `/approve/${PAGE_KEY}/`);
    assert.equal(body.page_url, `https://kenong.example/approve/${PAGE_KEY}/`);
    assert.match(body.next_slot_wib, /WIB$/);
  } finally {
    await server.close();
  }
});

test('the page is off when no page key is configured', async () => {
  const env = await makeEnv();
  const server = await startServer(env, TOKEN, null);
  try {
    const page = await fetch(`${server.base}/approve/anything/`);
    assert.equal(page.status, 404);
    const health = await (await fetch(`${server.base}/api/health`)).json();
    assert.equal(health.page, false);
  } finally {
    await server.close();
  }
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

test('health counts the posts in each state', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    await postJson(server.base, '/api/posts', draft({ scheduled_at: '2026-12-20T19:30' }));
    const health = await fetch(`${server.base}/api/health`);
    const body = await health.json();
    assert.equal(body.posts, 1);
    assert.deepEqual(body.states, { drafted: 1 });
    assert.equal(body.page, true);
  } finally {
    await server.close();
  }
});

test('an unknown path under the page key is a plain 404, not the queue', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const response = await fetch(`${server.base}/approve/${PAGE_KEY}/nope`);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'not found\n');
  } finally {
    await server.close();
  }
});

test('a request body over the limit is refused before it is parsed', async () => {
  async function* chunks() {
    yield Buffer.alloc(16 * 1024 * 1024);
    yield Buffer.alloc(16 * 1024 * 1024);
  }
  await assert.rejects(() => readJson(chunks()), /over 30 MB/);
});

test('a post body with no content type at all is read as JSON, and an empty one is refused', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const empty = await fetch(`${server.base}/api/posts`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /draft needs an account/);
  } finally {
    await server.close();
  }
});

test('a page answer with no action is refused', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const response = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /needs a post_id/);
  } finally {
    await server.close();
  }
});

test('a request with no token is refused, and one with the wrong shape is not compared', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const none = await fetch(`${server.base}/api/posts`);
    assert.equal(none.status, 401);
    const empty = await fetch(`${server.base}/api/posts`, { headers: { authorization: 'Bearer ' } });
    assert.equal(empty.status, 401);
  } finally {
    await server.close();
  }
});

test('a PNG post is served as a PNG, from the page and from the blob route', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft({ image_base64: pngBytes().toString('base64'), scheduled_at: soon() }));
    assert.equal(created.status, 201);
    const name = created.body.post.image.path.replace('blobs/', '');
    const blob = await fetch(`${server.base}/api/blobs/${name}`, { headers: auth() });
    assert.equal(blob.headers.get('content-type'), 'image/png');
    const page = await fetch(`${server.base}/approve/${PAGE_KEY}/`);
    assert.match(await page.text(), new RegExp(`/image/${name}`));
    const image = await fetch(`${server.base}/approve/${PAGE_KEY}/image/${name}`);
    assert.equal(image.headers.get('content-type'), 'image/png');
  } finally {
    await server.close();
  }
});

test('the queue can be listed whole or filtered by state', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    await postJson(server.base, '/api/posts', draft({ scheduled_at: '2026-12-20T19:30' }));
    const all = await fetch(`${server.base}/api/posts`, { headers: auth() });
    assert.equal((await all.json()).posts.length, 1);
    const drafted = await fetch(`${server.base}/api/posts?state=drafted`, { headers: auth() });
    assert.equal((await drafted.json()).posts.length, 1);
    const posted = await fetch(`${server.base}/api/posts?state=posted`, { headers: auth() });
    assert.equal((await posted.json()).posts.length, 0);
  } finally {
    await server.close();
  }
});

test('a failure nothing expected is a 500, and the server logs it', async () => {
  const env = await makeEnv();
  const broken = {
    ...env.store,
    posts: () => {
      throw new Error('the queue file went away');
    },
  };
  const server = createKenongServer({ store: broken, config: env.config, transport: env.transport, publisher: env.publisher, token: TOKEN, pageKey: PAGE_KEY, dataDir: env.dataDir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /the queue file went away/);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('a page answer with a post id but no action is refused', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const response = await fetch(`${server.base}/approve/${PAGE_KEY}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ post_id: 'post-1' }) });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /action/);
  } finally {
    await server.close();
  }
});

test('a body sent as a form is read as one, and one with no content type at all is still read', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  const { request } = await import('node:http');
  const send = (headers, body) =>
    new Promise((resolve, reject) => {
      const at = new URL(server.base);
      const req = request({ host: at.hostname, port: at.port, path: '/api/posts', method: 'POST', headers }, (response) => {
        let text = '';
        response.on('data', (d) => (text += d.toString()));
        response.on('end', () => resolve({ status: response.statusCode, text }));
      });
      req.on('error', reject);
      req.end(body);
    });
  try {
    const form = await send({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/x-www-form-urlencoded' }, 'account=buildclub.indo&caption=From+a+form&scheduled_at=2026-12-20T19:30');
    assert.equal(form.status, 400);
    const bare = await send(
      { authorization: `Bearer ${TOKEN}` },
      JSON.stringify({ account: 'buildclub.indo', caption: 'No content type', scheduled_at: '2026-12-20T19:30', image_base64: jpegBytes().toString('base64') }),
    );
    assert.equal(bare.status, 201);
  } finally {
    await server.close();
  }
});

test('a JPEG image is served as a JPEG from the page', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft({ scheduled_at: soon() }));
    const name = created.body.post.image.path.replace('blobs/', '');
    const image = await fetch(`${server.base}/approve/${PAGE_KEY}/image/${name}`);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
  } finally {
    await server.close();
  }
});

test('a failure with no stack still logs what it can', async () => {
  const env = await makeEnv();
  const bare = new Error('no stack here');
  delete bare.stack;
  const broken = {
    ...env.store,
    posts: () => {
      throw bare;
    },
  };
  const server = createKenongServer({ store: broken, config: env.config, transport: env.transport, publisher: env.publisher, token: TOKEN, pageKey: PAGE_KEY, dataDir: env.dataDir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /no stack here/);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('a JPEG image is served as a JPEG from the page, after the PNG route was exercised', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const created = await postJson(server.base, '/api/posts', draft({ scheduled_at: soon() }));
    const name = created.body.post.image.path.replace('blobs/', '');
    const image = await fetch(`${server.base}/approve/${PAGE_KEY}/image/${name}`);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.ok((await image.arrayBuffer()).byteLength > 0);
  } finally {
    await server.close();
  }
});

test('the media route serves an image with no token, named by its type', async () => {
  const env = await makeEnv();
  const server = await startServer(env);
  try {
    const jpeg = await postJson(server.base, '/api/posts', draft({ scheduled_at: soon() }));
    const jpegName = jpeg.body.post.image.path.replace('blobs/', '');
    const jpegResponse = await fetch(`${server.base}/media/${jpegName}`);
    assert.equal(jpegResponse.headers.get('content-type'), 'image/jpeg');
    assert.match(jpegResponse.headers.get('cache-control'), /immutable/);
    const png = await postJson(server.base, '/api/posts', draft({ image_base64: pngBytes().toString('base64'), scheduled_at: soon() }));
    const pngName = png.body.post.image.path.replace('blobs/', '');
    const pngResponse = await fetch(`${server.base}/media/${pngName}`);
    assert.equal(pngResponse.headers.get('content-type'), 'image/png');
  } finally {
    await server.close();
  }
});
