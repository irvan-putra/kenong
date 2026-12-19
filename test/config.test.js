import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findAccount, loadConfig, validateConfig, withDefaults } from '../src/config.js';
import { testConfig } from './helpers.js';

const account = { id: 'buildclub.indo', platform: 'instagram' };

test('the example config is valid as it ships', async () => {
  const config = await loadConfig(new URL('../kenong.example.json', import.meta.url).pathname);
  assert.equal(config.slots.length, 1);
  assert.equal(config.accounts.length, 2);
  assert.equal(config.transport.kind, 'console');
  assert.equal(config.public_url, null);
});

test('a config file that cannot be read or parsed says why', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-config-'));
  await assert.rejects(() => loadConfig(join(dir, 'missing.json')), /cannot read the config/);
  const broken = join(dir, 'broken.json');
  await writeFile(broken, '{nope');
  await assert.rejects(() => loadConfig(broken), /is not valid JSON/);
});

test('bad configs are refused with a plain reason', () => {
  const cases = [
    [{ timezone: 'Europe/London' }, /only knows Asia\/Jakarta/],
    [{ data_dir: '' }, /data_dir has to be a folder path/],
    [{ slots: [] }, /at least one time of day/],
    [{ slots: ['7:30'] }, /is not a time of day/],
    [{ slots: ['24:00'] }, /is not a time of day/],
    [{ approval_lead_minutes: 0 }, /approval_lead_minutes has to be a whole number/],
    [{ approval_lead_minutes: 1.5 }, /approval_lead_minutes has to be a whole number/],
    [{ nudge_after_minutes: -1 }, /nudge_after_minutes has to be a whole number/],
    [{ accounts: [] }, /at least one account/],
    [{ accounts: [null] }, /is not an object/],
    [{ accounts: [{ platform: 'x' }] }, /needs an id/],
    [{ accounts: [{ id: 'a' }] }, /needs a platform/],
    [{ accounts: [{ id: 'a', platform: 'x', max_caption: 0 }] }, /max_caption that is not a positive/],
    [{ accounts: [account, account] }, /listed twice/],
    [{ accounts: [account], transport: { kind: 'pigeon' } }, /transport.kind has to be one of/],
    [{ accounts: [account], transport: { kind: 'http' } }, /needs transport.url/],
    [{ accounts: [account], public_url: 'kenong.example' }, /public_url has to be the address/],
    [{ accounts: [{ id: 'mine', platform: 'x', publisher: 'x' }] }, /asks for X, which Kenong will not post to/],
    [{ accounts: [{ id: 'mine', platform: 'tiktok', publisher: 'tiktok' }] }, /has publisher "tiktok"/],
    [{ accounts: [{ id: 'mine', platform: 'youtube', privacy: 'secret' }] }, /has privacy "secret"/],
    [{ platform_retry_limit: 0 }, /platform_retry_limit has to be a whole number/],
  ];
  for (const [overrides, pattern] of cases) {
    assert.throws(() => validateConfig(withDefaults(overrides)), pattern, JSON.stringify(overrides));
  }
  assert.throws(() => validateConfig(null), /has to be a JSON object/);
});

test('an account can name its platform publisher and a privacy setting', () => {
  const config = validateConfig(withDefaults({ accounts: [{ id: 'mine', platform: 'youtube', publisher: 'youtube', privacy: 'unlisted' }] }));
  assert.equal(config.accounts[0].publisher, 'youtube');
  assert.equal(config.accounts[0].privacy, 'unlisted');
});

test('a public url is accepted when it is a real address', () => {
  const config = validateConfig(withDefaults({ accounts: [account], public_url: 'https://kenong.example' }));
  assert.equal(config.public_url, 'https://kenong.example');
});

test('an unknown account lists the ones that exist', () => {
  const config = testConfig();
  assert.equal(findAccount(config, 'buildclub.indo').platform, 'instagram');
  assert.throws(() => findAccount(config, 'nobody'), /no account called "nobody"; the config lists buildclub\.indo/);
});

test('a config with no transport at all is refused, naming what transport.kind may be', () => {
  assert.throws(
    () => validateConfig({ data_dir: 'data', slots: ['19:30'], approval_lead_minutes: 1, nudge_after_minutes: 1, platform_retry_limit: 3, accounts: [account] }),
    /transport\.kind has to be one of console, http/,
  );
});
