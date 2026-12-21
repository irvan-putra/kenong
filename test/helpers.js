// Shared scaffolding for the tests: a temp data folder, a config, a store, a
// transport that keeps what it was asked to send, and a clock that only moves
// when a test moves it.

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig, withDefaults } from '../src/config.js';
import { createPublisher } from '../src/publishers/index.js';
import { Store } from '../src/store.js';
import { MINUTE_MS, toWibStamp } from '../src/time.js';

// A slot in the future, in WIB wall-clock form. The CLI tests spawn the real binary and the server
// tests run the real server, so neither can freeze the clock: a date written down here stops being
// in the future the day the calendar passes it, and the draft comes back "missed" instead of
// "drafted". Ask for a slot relative to now instead.
export function slotAhead(minutes = 90) {
  return toWibStamp(new Date(Date.now() + minutes * MINUTE_MS));
}

// The same slot a day later, for a test that needs two posts in a known order.
export function slotTomorrow(minutes = 90) {
  return slotAhead(minutes + 24 * 60);
}

export const JPEG_SIGNATURE = [0xff, 0xd8, 0xff, 0xe0];
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function jpegBytes(size = 64) {
  const bytes = Buffer.alloc(Math.max(size, 16));
  JPEG_SIGNATURE.forEach((byte, index) => {
    bytes[index] = byte;
  });
  return bytes;
}

// A minimal JPEG that carries a real frame header, so the size reader has
// something honest to read.
export function jpegWithSize(width, height, extra = 32) {
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14, 1), sof, Buffer.alloc(extra, 2), Buffer.from([0xff, 0xd9])]);
}

export function pngBytes(size = 64) {
  const bytes = Buffer.alloc(Math.max(size, 16));
  PNG_SIGNATURE.forEach((byte, index) => {
    bytes[index] = byte;
  });
  return bytes;
}

// Placeholder credentials for the adapter tests. None of them is real, and the
// default fetch below throws, so a test that forgets to stub a call fails loudly
// instead of reaching a platform.
export const TEST_ENV = {
  KENONG_INSTAGRAM_TOKEN: 'test-instagram-token',
  KENONG_INSTAGRAM_USER_ID: '17841400000000000',
  KENONG_TELEGRAM_BOT_TOKEN: 'test-bot-token',
  KENONG_TELEGRAM_CHAT_ID: '@pythonid',
  KENONG_LINKEDIN_TOKEN: 'test-linkedin-token',
  KENONG_LINKEDIN_PERSON_ID: 'abc123person',
  KENONG_YOUTUBE_TOKEN: 'test-youtube-token',
};

export function noNetwork() {
  return async (url) => {
    throw new Error(`a test tried to reach the network: ${url}`);
  };
}

export function testConfig(overrides = {}) {
  return validateConfig(
    withDefaults({
      slots: ['19:30'],
      approval_lead_minutes: 60,
      nudge_after_minutes: 60,
      accounts: [{ id: 'buildclub.indo', platform: 'instagram', note: 'reminder only' }],
      ...overrides,
    }),
  );
}

export function createMemoryTransport({ failOnSend = false } = {}) {
  const sent = [];
  return {
    name: 'memory',
    sent,
    async send(message) {
      if (failOnSend) {
        throw new Error('the transport is down');
      }
      sent.push(message);
      return { messageId: `mem-${sent.length}` };
    },
  };
}

export function createClock(start = '2026-12-12T03:00:00.000Z') {
  let current = new Date(start);
  return {
    now: () => current,
    set: (iso) => {
      current = new Date(iso);
    },
    advance: (minutes) => {
      current = new Date(current.getTime() + minutes * 60000);
    },
  };
}

export async function makeEnv({ overrides = {}, start = '2026-12-12T03:00:00.000Z', transport = createMemoryTransport() } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-test-'));
  const dataDir = join(dir, 'data');
  await mkdir(dataDir, { recursive: true });
  const config = testConfig(overrides);
  const store = await Store.open(join(dataDir, 'state.json'));
  const publisher = createPublisher(config, { env: TEST_ENV, dataDir, fetchImpl: noNetwork() });
  const imagePath = join(dir, 'photo.jpg');
  await writeFile(imagePath, jpegBytes());
  const clock = createClock(start);
  return { dir, dataDir, config, store, publisher, transport, imagePath, clock };
}

// A tiny seeded generator, so a failing fuzz run can be repeated exactly.
export function seededRandom(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
