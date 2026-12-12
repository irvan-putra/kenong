import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { jpegBytes } from './helpers.js';

const run = promisify(execFile);
const bin = fileURLToPath(new URL('../bin/kenong.js', import.meta.url));

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'kenong-cli-'));
  const configPath = join(dir, 'kenong.json');
  await writeFile(
    configPath,
    JSON.stringify({
      data_dir: join(dir, 'data'),
      slots: ['19:30'],
      approval_lead_minutes: 60,
      nudge_after_minutes: 60,
      transport: { kind: 'console' },
      accounts: [{ id: 'buildclub.indo', platform: 'instagram', note: 'reminder only' }],
    }),
  );
  const imagePath = join(dir, 'photo.jpg');
  await writeFile(imagePath, jpegBytes());
  return { dir, configPath, imagePath };
}

async function cli(args, setupInfo, extraEnv = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [bin, ...args], {
      env: { ...process.env, KENONG_CONFIG: setupInfo.configPath, ...extraEnv },
      cwd: setupInfo.dir,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

test('check and slots describe the config without changing anything', async () => {
  const setupInfo = await setup();
  const checked = await cli(['check'], setupInfo);
  assert.equal(checked.code, 0);
  assert.match(checked.stdout, /1 account\(s\), slots 19:30 WIB/);
  const slots = await cli(['slots'], setupInfo);
  assert.equal(slots.code, 0);
  assert.match(slots.stdout, /next: .* 19:30 WIB/);
});

test('a draft, the queue, a reply and a batch all work from the command line', async () => {
  const setupInfo = await setup();
  const drafted = await cli(['draft', '--account', 'buildclub.indo', '--caption', 'A caption from the terminal.', '--image', setupInfo.imagePath, '--at', '2026-12-20T19:30'], setupInfo);
  assert.equal(drafted.code, 0, drafted.stderr);
  const postId = drafted.stdout.trim().split(' ')[0];
  assert.match(postId, /^post-/);

  const queue = await cli(['queue'], setupInfo);
  assert.match(queue.stdout, new RegExp(postId));
  assert.match(queue.stdout, /drafted/);

  const replied = await cli(['reply', postId, '--text', 'approve'], setupInfo);
  assert.equal(replied.code, 0, replied.stderr);
  assert.match(replied.stdout, new RegExp(`${postId} is approved`));

  const approved = await cli(['queue', '--state', 'approved'], setupInfo);
  assert.match(approved.stdout, new RegExp(postId));

  const second = await cli(['draft', '--account', 'buildclub.indo', '--caption', 'Second caption.', '--image', setupInfo.imagePath, '--at', '2026-12-21T19:30'], setupInfo);
  const secondId = second.stdout.trim().split(' ')[0];
  const batch = await cli(['approve-batch', secondId], setupInfo);
  assert.equal(batch.code, 0, batch.stderr);
  assert.match(batch.stdout, /approved 1/);

  const ticked = await cli(['tick'], setupInfo);
  assert.equal(ticked.code, 0);
  assert.match(ticked.stdout, /nothing due/);
});

test('the command line explains what is missing', async () => {
  const setupInfo = await setup();
  const noConfig = await cli(['check'], { configPath: join(setupInfo.dir, 'missing.json') });
  assert.equal(noConfig.code, 1);
  assert.match(noConfig.stderr, /cannot read the config/);

  const unknown = await cli(['dance'], setupInfo);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown command/);

  const noCaption = await cli(['draft', '--account', 'buildclub.indo', '--image', setupInfo.imagePath, '--at', '2026-12-20T19:30'], setupInfo);
  assert.equal(noCaption.code, 2);
  assert.match(noCaption.stderr, /needs --caption/);

  const noText = await cli(['reply', 'post-1'], setupInfo);
  assert.equal(noText.code, 2);
  assert.match(noText.stderr, /needs --text/);

  const noId = await cli(['approve-batch'], setupInfo);
  assert.equal(noId.code, 2);

  const help = await cli(['help'], setupInfo);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /kenong <command>/);
});

test('check names the publisher for each account and what it is missing', async () => {
  const setupInfo = await setup();
  const reminder = await cli(['check'], setupInfo);
  assert.equal(reminder.code, 0, reminder.stderr);
  assert.match(reminder.stdout, /account buildclub\.indo: reminder only/);

  const platformConfig = join(setupInfo.dir, 'platform.json');
  await writeFile(
    platformConfig,
    JSON.stringify({
      data_dir: join(setupInfo.dir, 'platform-data'),
      accounts: [{ id: 'buildclub.indo', platform: 'instagram', publisher: 'instagram' }],
    }),
  );
  const missing = await cli(['check'], { ...setupInfo, configPath: platformConfig });
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /instagram needs KENONG_INSTAGRAM_TOKEN, KENONG_INSTAGRAM_USER_ID/);
  const present = await cli(
    ['check'],
    { ...setupInfo, configPath: platformConfig },
    {
      KENONG_INSTAGRAM_TOKEN: 'placeholder-token',
      KENONG_INSTAGRAM_USER_ID: '17841400000000000',
    },
  );
  assert.equal(present.code, 0, present.stderr);
  assert.match(present.stdout, /instagram, credentials present/);
});

test('due prints the read-only answer as JSON', async () => {
  const setupInfo = await setup();
  const due = await cli(['due'], setupInfo);
  assert.equal(due.code, 0, due.stderr);
  const parsed = JSON.parse(due.stdout);
  assert.equal(parsed.count, 0);
  assert.equal(parsed.nothing_due, true);
  assert.match(parsed.next_slot_wib, /19:30 WIB$/);
  assert.equal(parsed.page_path, null);
  const withKey = await cli(['due'], setupInfo, { KENONG_PAGE_KEY: 'page-key-for-tests-0123456789' });
  assert.equal(JSON.parse(withKey.stdout).page_path, '/approve/page-key-for-tests-0123456789/');
});

test('serve refuses to start without its two secrets', async () => {
  const setupInfo = await setup();
  const noToken = await cli(['serve'], setupInfo);
  assert.equal(noToken.code, 1);
  assert.match(noToken.stderr, /refusing to start without a token/);
  const noPageKey = await cli(['serve'], setupInfo, { KENONG_TOKEN: 'a-test-token' });
  assert.equal(noPageKey.code, 1);
  assert.match(noPageKey.stderr, /refusing to start without KENONG_PAGE_KEY/);
});

test('a caption file is read as the caption', async () => {
  const setupInfo = await setup();
  const captionPath = join(setupInfo.dir, 'caption.txt');
  await writeFile(captionPath, 'A caption from a file.\n');
  const drafted = await cli(['draft', '--account', 'buildclub.indo', '--caption-file', captionPath, '--image', setupInfo.imagePath, '--at', '2026-12-20T19:30'], setupInfo);
  assert.equal(drafted.code, 0, drafted.stderr);
  assert.match(drafted.stdout, /A caption from a file/);
});
