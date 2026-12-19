import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageSize } from '../src/imagesize.js';
import { jpegBytes, jpegWithSize, pngBytes } from './helpers.js';

test('a JPEG frame header gives the pixel size', () => {
  assert.deepEqual(imageSize(jpegWithSize(1080, 1350)), { width: 1080, height: 1350 });
  assert.deepEqual(imageSize(jpegWithSize(320, 240)), { width: 320, height: 240 });
});

test('a PNG header gives the pixel size', () => {
  const bytes = Buffer.alloc(40);
  pngBytes(16).copy(bytes, 0);
  bytes.writeUInt32BE(1080, 16);
  bytes.writeUInt32BE(1080, 20);
  assert.deepEqual(imageSize(bytes), { width: 1080, height: 1080 });
});

test('an image whose header cannot be read says so instead of guessing', () => {
  assert.equal(imageSize(jpegBytes()), null);
  assert.equal(imageSize(Buffer.from('not an image at all')), null);
  assert.equal(imageSize(Buffer.alloc(0)), null);
  assert.equal(imageSize(null), null);
  const truncated = jpegWithSize(100, 100).subarray(0, 12);
  assert.equal(imageSize(truncated), null);
});

test('a PNG with a zero dimension is refused rather than reported as 0 wide', () => {
  const bytes = Buffer.alloc(40);
  pngBytes(16).copy(bytes, 0);
  bytes.writeUInt32BE(0, 16);
  bytes.writeUInt32BE(720, 20);
  assert.equal(imageSize(bytes), null);
});

test('JPEG markers before the frame header are skipped, including fill bytes', () => {
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xff]), Buffer.from([0xff, 0x01, 0x00, 0x02]), Buffer.from([0xff, 0xd0]), jpegWithSize(640, 480).subarray(2)]);
  assert.deepEqual(imageSize(bytes), { width: 640, height: 480 });
});

test('an image that ends before a frame header is unknown', () => {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 0xff, 0xd9]);
  assert.equal(imageSize(bytes), null);
});

test('a broken marker length does not run away', () => {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.equal(imageSize(bytes), null);
});

test('a JPEG that ends before its frame header is unknown', () => {
  assert.equal(imageSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.alloc(20)])), null);
});

test('a JPEG frame header with a zero height is refused, not reported as a size', () => {
  assert.equal(imageSize(jpegWithSize(100, 0)), null);
});
