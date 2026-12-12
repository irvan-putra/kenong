// The command line, for drafting a post, reading the queue, answering as him
// from a terminal, and running the ticker on the server.

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { approveBatch, handleReply } from './approval.js';
import { loadConfig } from './config.js';
import { createPost } from './post.js';
import { createPublisher } from './publishers/index.js';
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
  check
  serve           [--port 8787] [--insecure]

Every command takes --config <path> (default: $KENONG_CONFIG or ./kenong.json).
serve needs KENONG_TOKEN in the environment unless --insecure is passed.`;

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

async function openEnv(args, env) {
  const configPath = typeof args.config === 'string' ? args.config : (env.KENONG_CONFIG ?? 'kenong.json');
  const config = await loadConfig(configPath);
  const dataDir = resolve(config.data_dir);
  const store = await Store.open(join(dataDir, 'state.json'));
  const transport = createTransport(config, { token: env.KENONG_TOKEN });
  const publisher = createPublisher(config);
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
      const { config, dataDir } = await openEnv(args, env);
      stdout(`config ok: ${config.accounts.length} account(s), slots ${config.slots.join(', ')} WIB`);
      stdout(`data: ${dataDir}`);
      stdout(`transport: ${config.transport.kind}`);
      return 0;
    }

    if (command === 'slots') {
      const { config } = await openEnv(args, env);
      const next = nextSlotAfter(new Date(), config.slots);
      stdout(`slots: ${config.slots.join(', ')} WIB`);
      stdout(`next: ${formatWib(next)}`);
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
      const { config, store } = await openEnv(args, env);
      const result = await store.mutate(() => approveBatch({ store, config, ids, now: new Date() }));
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

    if (command === 'serve') {
      const { config, dataDir, store, transport, publisher } = await openEnv(args, env);
      const token = env.KENONG_TOKEN ?? null;
      assertServerReady({ token, allowInsecure: Boolean(args.insecure) });
      const port = Number(args.port ?? env.KENONG_PORT ?? 8787);
      const server = createKenongServer({ store, config, transport, publisher, token, dataDir, log: stderr });
      await new Promise((ready) => server.listen(port, '127.0.0.1', ready));
      const address = server.address();
      stdout(`kenong listening on http://127.0.0.1:${address.port}`);
      const loop = startLoop({ store, config, transport, publisher, intervalMinutes: 5, log: stderr });
      loop.run();
      return 0;
    }

    stderr(`unknown command "${command}"`);
    stdout(USAGE);
    return 2;
  } catch (error) {
    stderr(`${error.name}: ${error.message}`);
    return 1;
  }
}
