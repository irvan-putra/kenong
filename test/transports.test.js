import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConsoleTransport } from '../src/transports/console.js';
import { createHttpTransport } from '../src/transports/http.js';
import { createTransport } from '../src/transports/index.js';
import { testConfig } from './helpers.js';

const message = {
  kind: 'approval',
  post_id: 'post-1',
  text: 'Kenong · approval needed',
  caption: 'A caption',
  reply_hint: 'approve | skip',
  image_path: 'blobs/abc.jpg',
  image: { sha256: 'abc', mime: 'image/jpeg', bytes: 10 },
};

test('the console transport prints each message and numbers it', async () => {
  const lines = [];
  const transport = createConsoleTransport({ write: (line) => lines.push(line) });
  const first = await transport.send(message);
  const second = await transport.send({ ...message, kind: 'reminder' });
  assert.equal(transport.name, 'console');
  assert.deepEqual(first, { messageId: 'console-1' });
  assert.deepEqual(second, { messageId: 'console-2' });
  assert.match(lines[0], /approval · post-1 · console-1/);
  assert.match(lines[1], /approval needed/);
  assert.match(lines[2], /reminder · post-1 · console-2/);
});

test('the http transport posts one JSON body to the configured url', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ message_id: 'remote-9' }) };
  };
  const config = testConfig({ transport: { kind: 'http', url: 'https://chat.example/hook' } });
  const transport = createHttpTransport(config, { fetchImpl, token: 'secret-token' });
  const sent = await transport.send(message);
  assert.deepEqual(sent, { messageId: 'remote-9' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://chat.example/hook');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.authorization, 'Bearer secret-token');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.kind, 'approval');
  assert.equal(body.post_id, 'post-1');
  assert.equal(body.image.blob_url, '/api/blobs/abc.jpg');
  assert.equal(body.caption, 'A caption');
});

test('the http transport copes with an answer that has no id, and reports a failure', async () => {
  const config = testConfig({ transport: { kind: 'http', url: 'https://chat.example/hook' } });
  const quiet = createHttpTransport(config, {
    fetchImpl: async () => ({
      ok: true,
      json: async () => {
        throw new Error('not json');
      },
    }),
    token: '',
  });
  assert.deepEqual(await quiet.send(message), { messageId: 'http-1' });
  const broken = createHttpTransport(config, { fetchImpl: async () => ({ ok: false, status: 500 }) });
  await assert.rejects(() => broken.send(message), /answered 500/);
});

test('the http transport needs a url', () => {
  assert.throws(() => createHttpTransport({ transport: { kind: 'http' } }), /needs transport.url/);
});

test('createTransport picks the configured kind and refuses the rest', () => {
  assert.equal(createTransport(testConfig({ transport: { kind: 'console' } }), { write: () => {} }).name, 'console');
  assert.equal(
    createTransport(testConfig({ transport: { kind: 'http', url: 'https://example.test/hook' } }), {
      fetchImpl: async () => ({ ok: true }),
    }).name,
    'http',
  );
  assert.throws(() => createTransport({ transport: { kind: 'carrier-pigeon' } }), /is not one of console, http/);
});

test('the http transport sends nulls for what a message does not carry', async () => {
  const calls = [];
  const config = testConfig({ transport: { kind: 'http', url: 'https://chat.example/hook' } });
  const transport = createHttpTransport(config, {
    fetchImpl: async (url, options) => {
      calls.push(options);
      return { ok: true, json: async () => ({}) };
    },
    token: '',
  });
  await transport.send({ kind: 'reminder', post_id: 'post-2', text: 'plain' });
  const body = JSON.parse(calls[0].body);
  assert.equal(body.caption, null);
  assert.equal(body.reply_hint, null);
  assert.equal(body.image, null);
  assert.equal(calls[0].headers.authorization, undefined);
});

test('a transport config with no kind at all is the console', () => {
  assert.equal(createTransport({}).name, 'console');
});

function captureStdout() {
  const written = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  return { written, restore: () => (process.stdout.write = original) };
}

test('the console transport writes to stdout when nothing else is given', async () => {
  const capture = captureStdout();
  try {
    await createConsoleTransport().send({ kind: 'approval', post_id: 'post-3', text: 'hello' });
  } finally {
    capture.restore();
  }
  const written = capture.written;
  assert.match(written.join(''), /approval · post-3 · console-1/);
  assert.match(written.join(''), /hello/);
});

test('a config with no transport at all cannot make an http transport', () => {
  assert.throws(() => createHttpTransport({}), /needs transport.url/);
});

test('an image with no path still gets a blob url that says so', async () => {
  const calls = [];
  const config = testConfig({ transport: { kind: 'http', url: 'https://chat.example/hook' } });
  const transport = createHttpTransport(config, {
    fetchImpl: async (url, options) => {
      calls.push(options);
      return { ok: true, json: async () => ({}) };
    },
  });
  await transport.send({ kind: 'reminder', post_id: 'post-4', text: 'plain', image: { sha256: 'abc' } });
  assert.equal(JSON.parse(calls[0].body).image.blob_url, '/api/blobs/');
});
