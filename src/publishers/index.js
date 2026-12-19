// The publisher seam: one queue, four platform adapters, and the reminder path
// for everything without one. Which adapter a post uses comes from its account.

import { ConfigError } from '../errors.js';
import { createInstagramPublisher } from '../platforms/instagram.js';
import { createLinkedInPublisher } from '../platforms/linkedin.js';
import { createTelegramPublisher } from '../platforms/telegram.js';
import { createYouTubePublisher } from '../platforms/youtube.js';
import { createReminderPublisher } from './reminder.js';

export const REMINDER = 'reminder';

export const ADAPTERS = {
  instagram: {
    label: 'Instagram',
    create: createInstagramPublisher,
    needs: ['KENONG_INSTAGRAM_TOKEN', 'KENONG_INSTAGRAM_USER_ID'],
    doc: 'docs/platform-adapters.md#instagram',
  },
  telegram: {
    label: 'Telegram',
    create: createTelegramPublisher,
    needs: ['KENONG_TELEGRAM_BOT_TOKEN', 'KENONG_TELEGRAM_CHAT_ID'],
    doc: 'docs/platform-adapters.md#telegram',
  },
  linkedin: {
    label: 'LinkedIn',
    create: createLinkedInPublisher,
    needs: ['KENONG_LINKEDIN_TOKEN', 'KENONG_LINKEDIN_PERSON_ID'],
    doc: 'docs/platform-adapters.md#linkedin',
  },
  youtube: {
    label: 'YouTube',
    create: createYouTubePublisher,
    needs: ['KENONG_YOUTUBE_TOKEN'],
    doc: 'docs/platform-adapters.md#youtube',
  },
};

export function publisherNameFor(config, accountId) {
  const account = config.accounts.find((candidate) => candidate.id === accountId);
  if (!account) {
    throw new ConfigError(`no account called "${accountId}"`);
  }
  return account.publisher ?? REMINDER;
}

// Which credentials an account's adapter wants, without printing any of them.
export function credentialReport(config, env = process.env) {
  return config.accounts.map((account) => {
    const publisher = account.publisher ?? REMINDER;
    const adapter = ADAPTERS[publisher];
    if (!adapter) {
      // The reminder path has nothing to log in to, so it asks for no credential.
      return { account: account.id, publisher, missing: [] };
    }
    const missing = adapter.needs.filter((name) => typeof env[name] !== 'string' || env[name].trim() === '');
    return { account: account.id, publisher, missing };
  });
}

export function createPublisher(config, deps = {}) {
  const env = deps.env ?? process.env;
  const adapters = new Map();
  for (const account of config.accounts) {
    const name = account.publisher ?? REMINDER;
    if (name === REMINDER || adapters.has(name)) {
      continue;
    }
    const adapter = ADAPTERS[name];
    if (!adapter) {
      throw new ConfigError(`account ${account.id} asks for publisher "${name}", which Kenong does not have`);
    }
    adapters.set(name, adapter.create({ ...deps, env, config }));
  }
  const reminder = createReminderPublisher();
  return {
    name: 'publisher-dispatch',
    adapters: [...adapters.keys()],
    publisherFor: (accountId) => publisherNameFor(config, accountId),
    async publish({ post, transport, config: liveConfig, now }) {
      const name = publisherNameFor(liveConfig, post.account);
      if (name === REMINDER) {
        return reminder.publish({ post, transport, config: liveConfig, now });
      }
      const adapter = adapters.get(name);
      if (!adapter) {
        throw new ConfigError(`no adapter is loaded for ${name}`);
      }
      return adapter.publish({ post, transport, config: liveConfig, now });
    },
  };
}
