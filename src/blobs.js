// Images are stored by content hash, so the queue holds the exact bytes it will
// publish and a re-used image is stored once. Only JPEG and PNG are accepted
// while there is no platform adapter to convert anything.

import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ValidationError } from './errors.js';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const SIGNATURES = [
  {
    mime: 'image/jpeg',
    extension: '.jpg',
    matches: (bytes) => bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  {
    mime: 'image/png',
    extension: '.png',
    matches: (bytes) => bytes.length > 7 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
  },
];

export function sniffImage(bytes) {
  return SIGNATURES.find((signature) => signature.matches(bytes)) ?? null;
}

export async function ingestImageBytes(dataDir, bytes, label = 'the image') {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new ValidationError(`${label} is empty`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new ValidationError(`${label} is ${bytes.length} bytes, over the 20 MB limit`);
  }
  const signature = sniffImage(bytes);
  if (!signature) {
    throw new ValidationError(`${label} is not a JPEG or PNG; this version stores only those two`);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const name = `${sha256}${signature.extension}`;
  const blobDir = join(dataDir, 'blobs');
  const absolute = join(blobDir, name);
  await mkdir(blobDir, { recursive: true });
  let exists = true;
  try {
    await stat(absolute);
  } catch {
    exists = false;
  }
  if (!exists) {
    await writeFile(absolute, bytes);
  }
  return { path: `blobs/${name}`, sha256, bytes: bytes.length, mime: signature.mime };
}

export async function ingestImage(dataDir, sourcePath) {
  let bytes;
  try {
    bytes = await readFile(sourcePath);
  } catch (error) {
    throw new ValidationError(`cannot read the image at ${sourcePath}: ${error.message}`);
  }
  return ingestImageBytes(dataDir, bytes, `the image at ${sourcePath}`);
}

export async function readBlob(blobDir, name) {
  if (!/^[0-9a-f]{64}\.(jpg|png)$/.test(name)) {
    throw new ValidationError(`${name} is not a stored image name`);
  }
  return readFile(join(blobDir, name));
}
