// The page the page checks read. Kenong builds its approval page at request time, so the checks
// that look at a page (titles, size, links, accessibility) need one on disk first: this renders it
// from a fixture queue, the same way the server renders it from the real one, into .tools/page/.
//
// The fixture covers every card the page can show: waiting for approval, approved late, missed,
// a reminder to post by hand, one approved for a future slot, one posted and one skipped. A page
// measured with an empty queue would be a page nobody sees.
//
// Run: node tools/build_page.js        build .tools/page/
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendApproval } from '../src/approval.js';
import { withDefaults } from '../src/config.js';
import { renderApprovalPage } from '../src/page.js';
import { createPost } from '../src/post.js';
import { transition } from '../src/queue.js';
import { Store } from '../src/store.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the built page and its images go. */
export const OUT = join(ROOT, '.tools', 'page');
/** The key the fixture page is built under; the real one is an environment secret. */
export const PAGE_KEY = 'fixture-page-key-0123456789ab';

const ACCOUNTS = [
  { id: 'buildclub.indo', platform: 'instagram', note: 'professional account, Standard Access' },
  { id: 'whatsapp-broadcast', platform: 'whatsapp', note: 'no official posting API, always a reminder' },
];

/**
 * The fixture's config: the same shape a real one has, pointing at the fixture's data folder.
 * @param {string} dir where the fixture is built
 * @returns {any} a validated config
 */
export function fixtureConfig(dir) {
  return withDefaults({
    data_dir: join(dir, 'data'),
    slots: ['19:30'],
    approval_lead_minutes: 1440,
    nudge_after_minutes: 60,
    accounts: ACCOUNTS,
  });
}

const START = new Date('2026-12-12T11:00:00.000Z');

/** A JPEG with a real frame header, so the page can print the image's pixel size. */
export function fixtureJpeg(width, height, extra = 32) {
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14, 1), sof, Buffer.alloc(extra, 2), Buffer.from([0xff, 0xd9])]);
}

/**
 * One post, in a state the page has a card for. Its id is renamed to a fixed one: the real ids
 * carry random bytes, and a fixture page that differs on every build would make the size check
 * drift a byte at a time for no reason.
 * @param {any} store the fixture queue
 * @param {string} path the image on disk
 * @param {{id: string, caption: string, account?: string, at: string, to: string}} o
 * @param {any} config the fixture config
 * @returns {Promise<any>} the post
 */
async function draft(store, path, o, config) {
  const post = await createPost(store, config, { account: o.account ?? 'buildclub.indo', caption: o.caption, scheduled_at: o.at, image_path: path }, { now: START, dataDir: config.data_dir });
  transition(post, o.to, { reason: 'fixture', now: START });
  delete store.data.posts[post.id];
  post.id = o.id;
  store.putPost(post);
  return post;
}

/**
 * The fixture queue, in the shapes the page prints.
 * @param {string} [dir] where to build it
 * @returns {Promise<any>} the store it built
 */
export async function buildFixture(dir = OUT) {
  const config = fixtureConfig(dir);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, 'data'), { recursive: true });
  const imagePath = join(dir, 'fixture.jpg');
  await writeFile(imagePath, fixtureJpeg(1080, 1350));
  const store = await Store.open(join(dir, 'data', 'state.json'));

  const waiting = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-waiting',
      caption: 'BlockX is three feed posts and a story this week: the venue, the mentors, and the one line that explains what the weekend is for.',
      at: '2026-12-12T19:30',
      to: 'drafted',
    },
    config,
  );
  await sendApproval({ store, config, transport: { send: async () => ({ messageId: null }) }, post: waiting, now: START });

  const late = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-late',
      caption: 'The call for mentors closes on Friday. One paragraph, one form, and a date for the first session.',
      at: '2026-12-11T19:30',
      to: 'approved',
    },
    config,
  );
  transition(late, 'late_choice', { reason: 'approved after its slot', now: START });

  const missed = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-missed',
      caption: 'A reminder that the meetup moved to the second Thursday, with the same room and the same time.',
      at: '2026-12-10T19:30',
      to: 'drafted',
    },
    config,
  );
  transition(missed, 'missed', { reason: 'its slot passed without an approval', now: START });
  missed.delivery = 'reminder';

  const byHand = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-by-hand',
      caption: 'Post this one by hand: the broadcast list has no API, and the caption is short enough to paste.',
      account: 'whatsapp-broadcast',
      at: '2026-12-09T19:30',
      to: 'approved',
    },
    config,
  );
  transition(byHand, 'posted', { reason: 'published as a reminder', now: START });
  byHand.delivery = 'reminder';

  const upcoming = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-upcoming',
      caption: 'Already approved, waiting for its slot on Saturday: the year in review, with the numbers read off the queue.',
      at: '2026-12-13T19:30',
      to: 'approved',
    },
    config,
  );
  void upcoming;

  const posted = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-posted',
      caption: 'Posted at its slot through Instagram, with the first comment carrying the link.',
      at: '2026-12-08T19:30',
      to: 'approved',
    },
    config,
  );
  transition(posted, 'posted', { reason: 'published at its slot', now: START });
  posted.delivery = 'instagram';
  posted.published_at = '2026-12-08T12:30:00.000Z';

  const skipped = await draft(
    store,
    imagePath,
    {
      id: 'post-fixture-skipped',
      caption: 'Skipped: the venue changed and this one no longer says anything true.',
      at: '2026-12-07T19:30',
      to: 'skipped',
    },
    config,
  );
  void skipped;

  return store;
}

/**
 * Build the page and the images it points at.
 * @param {{out?: string, key?: string, now?: Date}} [o]
 * @returns {Promise<{file: string, html: string}>} what was written
 */
export async function build(o = {}) {
  const out = o.out ?? OUT;
  const key = o.key ?? PAGE_KEY;
  const store = await buildFixture(out);
  const config = fixtureConfig(out);
  const html = await renderApprovalPage({ store, config, pageKey: key, dataDir: config.data_dir, now: o.now ?? START });
  await writeFile(join(out, 'index.html'), html);
  const images = new Set([...html.matchAll(/\/image\/([0-9a-f]{64}\.(?:jpg|png))/g)].map((match) => match[1]));
  for (const name of images) {
    await mkdir(join(out, 'approve', key, 'image'), { recursive: true });
    await writeFile(join(out, 'approve', key, 'image', name), fixtureJpeg(1080, 1350));
  }
  return { file: join(out, 'index.html'), html };
}

// The command line as a process: the guard below only runs when the file is executed directly.
/* c8 ignore next 4 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const { html } = await build();
  console.log('built .tools/page/index.html, ' + html.length + ' bytes');
}
