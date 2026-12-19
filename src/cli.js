// The command line, for drafting a post, reading the queue, answering as him
// from a terminal, and running the ticker on the server.

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { approveBatch, handleReply } from './approval.js';
import { loadConfig } from './config.js';
import { dueSummary } from './due.js';
import { createPost } from './post.js';
import { createPublisher, credentialReport } from './publishers/index.js';
import { summarise } from './render.js';
import { startLoop, tick } from './scheduler.js';
import { assertServerReady, createKenongServer } from './server.js';
import { Store } from './store.js';
import { formatWib, nextSlotAfter } from './time.js';
import { createTransport } from './transports/index.js';

const USAGE = `kenong <command> [options]

  draft           --account <id> --image <path> --at <2026-12-20T19:30> (--caption <text> | --caption-file <path>)
  queue           [--state <state>]
  reply <post-id> (--text <text> | --text-file <path>)
  approve-batch   <post-id> [<post-id> ...]
  tick
  slots
  due             the read-only answer: what needs him now, and the next slot
  check
  serve           [--port 8787] [--insecure] [--no-page]

Every command takes --config <path> (default: $KENONG_CONFIG or ./kenong.json).
serve needs KENONG_TOKEN and KENONG_PAGE_KEY in the environment unless
--insecure (local runs only) and --no-page (API only) say otherwise.`;

export function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token.startsWith('--')) {
      const [key, inline] = token.slice(2).split('=');
      if (inline !== undefined) {
        args[key] = inline;
      } else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith('--')) {
        args[key] = argv[index + 1];
        index += 1;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

async function textFrom(args, flag) {
  const fileFlag = `${flag}-file`;
  if (typeof args[fileFlag] === 'string') {
    return readFile(args[fileFlag], 'utf8');
  }
  if (typeof args[flag] === 'string') {
    return args[flag];
  }
  return null;
}

async function openEnv(args, env, { withPublisher = true } = {}) {
  const configPath = typeof args.config === 'string' ? args.config : (env.KENONG_CONFIG ?? 'kenong.json');
  const config = await loadConfig(configPath);
  const dataDir = resolve(config.data_dir);
  const store = await Store.open(join(dataDir, 'state.json'));
  const transport = createTransport(config, { token: env.KENONG_TOKEN });
  const publisher = withPublisher ? createPublisher(config, { env, dataDir }) : null;
  return { config, dataDir, store, transport, publisher };
}

export async function runCli(argv, { stdout = (line) => console.log(line), stderr = (line) => console.error(line), env = process.env } = {}) {
  const args = parseArgs(argv);
  const command = args._[0] ?? 'help';
  if (command === 'help' || command === '--help') {
    stdout(USAGE);
    return 0;
  }
  try {
    if (command === 'check') {
      const { config, dataDir } = await openEnv(args, env, { withPublisher: false });
      stdout(`config ok: ${config.accounts.length} account(s), slots ${config.slots.join(', ')} WIB`);
      stdout(`data: ${dataDir}`);
      stdout(`transport: ${config.transport.kind}`);
      let problem = null;
      for (const entry of credentialReport(config, env)) {
        if (entry.publisher === 'reminder') {
          stdout(`account ${entry.account}: reminder only`);
          continue;
        }
        if (entry.missing.length > 0) {
          problem = `account ${entry.account}: ${entry.publisher} needs ${entry.missing.join(', ')}`;
          stdout(problem);
          continue;
        }
        stdout(`account ${entry.account}: ${entry.publisher}, credentials present`);
      }
      if (problem) {
        return 1;
      }
      return 0;
    }

    if (command === 'slots') {
      const { config } = await openEnv(args, env);
      const next = nextSlotAfter(new Date(), config.slots);
      stdout(`slots: ${config.slots.join(', ')} WIB`);
      stdout(`next: ${formatWib(next)}`);
      return 0;
    }

    if (command === 'due') {
      const { config, store } = await openEnv(args, env);
      const pageKey = env.KENONG_PAGE_KEY ?? null;
      const pagePath = pageKey ? `/approve/${pageKey}/` : null;
      const pageUrl = pageKey && config.public_url ? `${config.public_url.replace(/\/+$/, '')}${pagePath}` : null;
      stdout(JSON.stringify(dueSummary({ store, config, pagePath, pageUrl, now: new Date() }), null, 2));
      return 0;
    }

    if (command === 'draft') {
      const { config, dataDir, store, transport, publisher } = await openEnv(args, env);
      const caption = await textFrom(args, 'caption');
      if (caption === null) {
        stderr('a draft needs --caption or --caption-file');
        return 2;
      }
      const firstComment = await textFrom(args, 'first-comment');
      const post = await store.mutate(async () => {
        const created = await createPost(
          store,
          config,
          {
            account: args.account,
            caption,
            first_comment: firstComment,
            image_path: args.image,
            scheduled_at: args.at,
          },
          { now: new Date(), dataDir },
        );
        await tick({ store, config, transport, publisher, now: new Date() });
        return created;
      });
      stdout(summarise(post));
      return 0;
    }

    if (command === 'queue') {
      const { store } = await openEnv(args, env);
      const posts = store
        .posts()
        .filter((post) => !args.state || post.state === args.state)
        .sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at));
      if (posts.length === 0) {
        stdout('the queue is empty');
        return 0;
      }
      for (const post of posts) {
        stdout(summarise(post));
      }
      return 0;
    }

    if (command === 'reply') {
      const postId = args._[1];
      if (!postId) {
        stderr('reply needs a post id');
        return 2;
      }
      const text = await textFrom(args, 'text');
      if (text === null) {
        stderr('reply needs --text or --text-file');
        return 2;
      }
      const { config, store, transport, publisher } = await openEnv(args, env);
      const result = await store.mutate(() => handleReply({ store, config, transport, publisher, postId, text, now: new Date() }));
      stdout(`${result.action}: ${result.post.id} is ${result.post.state}`);
      return 0;
    }

    if (command === 'approve-batch') {
      const ids = args._.slice(1);
      if (ids.length === 0) {
        stderr('approve-batch needs at least one post id');
        return 2;
      }
      const { store } = await openEnv(args, env);
      const result = await store.mutate(() => approveBatch({ store, ids, now: new Date() }));
      stdout(`approved ${result.approved.length}`);
      for (const skipped of result.skipped) {
        stdout(`skipped ${skipped.id}: ${skipped.reason}`);
      }
      return 0;
    }

    if (command === 'tick') {
      const { config, store, transport, publisher } = await openEnv(args, env);
      const actions = await store.mutate(() => tick({ store, config, transport, publisher, now: new Date(), log: stderr }));
      if (actions.length === 0) {
        stdout('nothing due');
      }
      for (const action of actions) {
        stdout(`${action.type} ${action.post_id}`);
      }
      return 0;
    }

    /* c8 ignore start */
    // A listening server stopped by a signal cannot hand its coverage back to the run that started
    // it; the spawned test in test/cli.test.js is what exercises this command.
    if (command === 'serve') {
      const { config, dataDir, store, transport, publisher } = await openEnv(args, env);
      const token = env.KENONG_TOKEN ?? null;
      const pageKey = env.KENONG_PAGE_KEY ?? null;
      assertServerReady({ token, allowInsecure: Boolean(args.insecure), pageKey, pageDisabled: Boolean(args['no-page']) });
      const port = Number(args.port ?? env.KENONG_PORT ?? 8787);
      const server = createKenongServer({ store, config, transport, publisher, token, pageKey, dataDir, log: stderr });
      await new Promise((ready) => {
        server.listen(port, '127.0.0.1', () => ready(undefined));
      });
      const address = server.address();
      const listening = typeof address === 'object' && address !== null ? address.port : port;
      stdout(`kenong listening on http://127.0.0.1:${listening}`);
      for (const entry of credentialReport(config, env)) {
        stdout(`publisher: ${entry.account} -> ${entry.publisher}${entry.missing.length ? ` (missing ${entry.missing.join(', ')})` : ''}`);
      }
      if (pageKey) {
        stdout(`approval page: /approve/<KENONG_PAGE_KEY>/ (${pageKey.length} characters, kept out of the log)`);
        stdout('the full link is in GET /api/due as page_path, and as page_url when public_url is set');
      } else {
        stdout('approval page: off, API only');
      }
      const loop = startLoop({ store, config, transport, publisher, intervalMinutes: 5, log: stderr });
      loop.run();
      return 0;
    }
    /* c8 ignore stop */

    stderr(`unknown command "${command}"`);
    stdout(USAGE);
    return 2;
  } catch (error) {
    stderr(`${error.name}: ${error.message}`);
    return 1;
  }
}
