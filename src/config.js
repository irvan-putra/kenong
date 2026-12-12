// One config object for the whole process. It is read from a JSON file, checked
// once at startup, and never carries a credential: the token comes from the
// environment, see docs/approval-channel.md.

import { readFile } from 'node:fs/promises';
import { ConfigError } from './errors.js';

export const DEFAULT_CONFIG = {
  timezone: 'Asia/Jakarta',
  data_dir: 'data',
  slots: ['19:30'],
  approval_lead_minutes: 24 * 60,
  platform_retry_limit: 3,
  public_url: null,
  nudge_after_minutes: 60,
  transport: { kind: 'console' },
  accounts: [],
};

export const TRANSPORT_KINDS = ['console', 'http'];
export const PUBLISHERS = ['reminder', 'instagram', 'telegram', 'linkedin', 'youtube'];
export const PRIVACY = ['public', 'unlisted', 'private'];

function requirePositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${name} has to be a whole number of minutes above zero`);
  }
}

function checkSlot(slot) {
  if (typeof slot !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot)) {
    throw new ConfigError(`slot "${slot}" is not a time of day; write it as 19:30`);
  }
}

function checkAccount(account, index) {
  if (typeof account !== 'object' || account === null) {
    throw new ConfigError(`account ${index} is not an object`);
  }
  if (typeof account.id !== 'string' || account.id.trim() === '') {
    throw new ConfigError(`account ${index} needs an id, for example "buildclub.indo"`);
  }
  if (typeof account.platform !== 'string' || account.platform.trim() === '') {
    throw new ConfigError(`account ${account.id} needs a platform, for example "instagram"`);
  }
  if (account.max_caption !== undefined && (!Number.isInteger(account.max_caption) || account.max_caption <= 0)) {
    throw new ConfigError(`account ${account.id} has a max_caption that is not a positive whole number`);
  }
  if (account.publisher !== undefined) {
    if (account.publisher === 'x') {
      throw new ConfigError(`account ${account.id} asks for X, which Kenong will not post to: X charges per post, so it stays reminder-only`);
    }
    if (!PUBLISHERS.includes(account.publisher)) {
      throw new ConfigError(`account ${account.id} has publisher "${account.publisher}"; use ${PUBLISHERS.join(', ')}`);
    }
  }
  if (account.privacy !== undefined && !PRIVACY.includes(account.privacy)) {
    throw new ConfigError(`account ${account.id} has privacy "${account.privacy}"; use ${PRIVACY.join(', ')}`);
  }
}

export function validateConfig(config) {
  if (typeof config !== 'object' || config === null) {
    throw new ConfigError('the config has to be a JSON object');
  }
  if (config.timezone !== undefined && config.timezone !== 'Asia/Jakarta') {
    throw new ConfigError('this version only knows Asia/Jakarta, and Jakarta has no daylight saving');
  }
  if (typeof config.data_dir !== 'string' || config.data_dir.trim() === '') {
    throw new ConfigError('data_dir has to be a folder path');
  }
  if (!Array.isArray(config.slots) || config.slots.length === 0) {
    throw new ConfigError('slots has to list at least one time of day, for example ["19:30"]');
  }
  config.slots.forEach(checkSlot);
  requirePositiveInteger(config.approval_lead_minutes, 'approval_lead_minutes');
  requirePositiveInteger(config.nudge_after_minutes, 'nudge_after_minutes');
  requirePositiveInteger(config.platform_retry_limit, 'platform_retry_limit');
  if (!Array.isArray(config.accounts) || config.accounts.length === 0) {
    throw new ConfigError('accounts has to list at least one account');
  }
  config.accounts.forEach(checkAccount);
  const ids = new Set();
  for (const account of config.accounts) {
    if (ids.has(account.id)) {
      throw new ConfigError(`account ${account.id} is listed twice`);
    }
    ids.add(account.id);
  }
  if (config.public_url !== null && config.public_url !== undefined) {
    if (typeof config.public_url !== 'string' || !/^https?:\/\/[^\s]+$/.test(config.public_url)) {
      throw new ConfigError('public_url has to be the address Kenong is reached at, starting with http:// or https://');
    }
  }
  const transport = config.transport ?? {};
  if (!TRANSPORT_KINDS.includes(transport.kind)) {
    throw new ConfigError(`transport.kind has to be one of ${TRANSPORT_KINDS.join(', ')}`);
  }
  if (transport.kind === 'http' && (typeof transport.url !== 'string' || transport.url.trim() === '')) {
    throw new ConfigError('transport.kind "http" needs transport.url');
  }
  return config;
}

export function withDefaults(partial) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...partial,
    transport: { ...DEFAULT_CONFIG.transport, ...(partial?.transport ?? {}) },
    accounts: partial?.accounts ?? DEFAULT_CONFIG.accounts,
  };
  return merged;
}

export async function loadConfig(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`cannot read the config at ${path}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`the config at ${path} is not valid JSON: ${error.message}`);
  }
  return validateConfig(withDefaults(parsed));
}

export function findAccount(config, id) {
  const account = config.accounts.find((candidate) => candidate.id === id);
  if (!account) {
    const known = config.accounts.map((candidate) => candidate.id).join(', ');
    throw new ConfigError(`no account called "${id}"; the config lists ${known}`);
  }
  return account;
}
