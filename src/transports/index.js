// A transport delivers one message and reports the id it was given. Everything
// that decides what to send lives above this line, so swapping the chat channel
// never touches the queue.

import { ConfigError } from '../errors.js';
import { createConsoleTransport } from './console.js';
import { createHttpTransport } from './http.js';

export function createTransport(config, options = {}) {
  const kind = config.transport?.kind ?? 'console';
  if (kind === 'console') {
    return createConsoleTransport(options);
  }
  if (kind === 'http') {
    return createHttpTransport(config, options);
  }
  throw new ConfigError(`transport "${kind}" is not one of console, http`);
}
