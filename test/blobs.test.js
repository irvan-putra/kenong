import assert from 'node:assert/strict';
import { mkdtemp, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ingestImage, ingestImageBytes, readBlob, sniffImage, MAX_IMAGE_BYTES } from '../src/blobs.js';
import { jpegBytes, pngBytes } from './helpers.js';

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'kenong-blob-'));
}

test('a JPEG is stored under its content hash', async () => {
  const dir = await tempDir();
  const stored = await ingestImageBytes(dir, jpegBytes());
  assert.match(stored.path, /^blobs\/[0-9a-f]{64}\.jpg$/);
  assert.equal(stored.mime, 'image/jpeg');
  assert.equal(stored.bytes, 64);
  const names = await readdir(join(dir, 'blobs'));
  assert.deepEqual(names, [stored.path.replace('blobs/', '')]);
});

test('the same bytes are stored once and keep the same path', async () => {
  const dir = await tempDir();
  const first = await ingestImageBytes(dir, jpegBytes(100));
  const second = await ingestImageBytes(dir, jpegBytes(100));
  assert.equal(first.path, second.path);
  assert.equal((await readdir(join(dir, 'blobs'))).length, 1);
  const different = await ingestImageBytes(dir, jpegBytes(101));
  assert.notEqual(different.path, first.path);
});

test('a PNG is accepted and named .png', async () => {
  const dir = await tempDir();
  const stored = await ingestImageBytes(dir, pngBytes());
  assert.match(stored.path, /\.png$/);
  assert.equal(stored.mime, 'image/png');
});

test('anything that is not an image is refused', async () => {
  const dir = await tempDir();
  await assert.rejects(() => ingestImageBytes(dir, Buffer.from('hello there')), /is not a JPEG or PNG/);
  await assert.rejects(() => ingestImageBytes(dir, Buffer.alloc(0)), /is empty/);
  await assert.rejects(() => ingestImageBytes(dir, 'not bytes'), /is empty/);
  assert.equal(sniffImage(Buffer.from('nope')), null);
});

test('an image over the size limit is refused', async () => {
  const dir = await tempDir();
  const tooBig = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  jpegBytes(16).copy(tooBig, 0, 0, 16);
  await assert.rejects(() => ingestImageBytes(dir, tooBig), /over the 20 MB limit/);
});

test('ingestImage reports an unreadable path', async () => {
  const dir = await tempDir();
  await assert.rejects(() => ingestImage(dir, '/no/such/photo.jpg'), /cannot read the image/);
});

test('readBlob only serves stored image names', async () => {
  const dir = await tempDir();
  const stored = await ingestImageBytes(dir, jpegBytes());
  const name = stored.path.replace('blobs/', '');
  const bytes = await readBlob(join(dir, 'blobs'), name);
  assert.equal(bytes.length, 64);
  await assert.rejects(() => readBlob(join(dir, 'blobs'), '../state.json'), /is not a stored image name/);
});

test('the stored file keeps the exact bytes', async () => {
  const dir = await tempDir();
  const original = jpegBytes(200);
  const stored = await ingestImageBytes(dir, original);
  const onDisk = await stat(join(dir, stored.path));
  assert.equal(onDisk.size, original.length);
});
