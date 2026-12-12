// Platform failures are told apart on purpose: a rejected token, a missing
// scope, a rate limit and a refused post need different answers from the queue,
// and one generic "failed" hides which one happened.

import { ConfigError, KenongError } from '../errors.js';

export class PlatformError extends KenongError {
  constructor(platform, message, { code = null, status = null, retryable = false, retryAfterSeconds = null } = {}) {
    super(message);
    this.platform = platform;
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// The credential was not accepted: expired, revoked, or never valid.
export class PlatformAuthError extends PlatformError {}

// The credential is fine but the app lacks a permission the call needs.
export class PlatformScopeError extends PlatformError {}

// Too many calls, or a quota is spent. Retryable unless the quota is the cause.
export class PlatformRateLimitError extends PlatformError {
  constructor(platform, message, options = {}) {
    super(platform, message, { ...options, retryable: options.retryable ?? true });
  }
}

// The platform is down or the network failed. Worth trying again.
export class PlatformUnavailableError extends PlatformError {
  constructor(platform, message, options = {}) {
    super(platform, message, { ...options, retryable: true });
  }
}

// The platform read the request and refused the post itself.
export class PlatformRejectedError extends PlatformError {}

// Anything else the platform answered with.
export class PlatformRequestError extends PlatformError {}

function reasonOf(body) {
  const error = body?.error;
  if (!error) {
    return { code: null, reason: null, message: null, type: null };
  }
  if (typeof error === 'string') {
    return { code: error, reason: error, message: error, type: null };
  }
  const reason = Array.isArray(error.errors) ? (error.errors[0]?.reason ?? null) : (error.reason ?? null);
  const code = reason ?? error.code ?? error.status ?? null;
  const type = error.type ?? null;
  const message = error.message ?? error.description ?? null;
  return { code, reason, message, type };
}

function retryAfter(response) {
  const header = response?.headers?.get?.('retry-after');
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

// One place that turns a response into the error the queue should record.
export function errorForResponse(platform, response, body, text = '') {
  const status = response?.status ?? 0;
  const { code, reason, message, type } = reasonOf(body);
  const said = message ?? text.slice(0, 200) ?? '';
  const options = { code, status, retryAfterSeconds: retryAfter(response) };

  if (status === 429) {
    return new PlatformRateLimitError(platform, `${platform} is rate limiting this app: ${said}`, options);
  }
  if (status === 401) {
    return new PlatformAuthError(platform, `${platform} did not accept the token: ${said}`, options);
  }
  if (status === 403) {
    const quota = reason === 'quotaExceeded' || reason === 'rateLimitExceeded';
    if (quota) {
      return new PlatformRateLimitError(platform, `${platform} quota is spent: ${said}`, { ...options, retryable: false });
    }
    return new PlatformScopeError(platform, `${platform} refused the call for lack of permission: ${said}`, options);
  }
  if (status >= 500) {
    return new PlatformUnavailableError(platform, `${platform} is not answering properly (${status}): ${said}`, options);
  }
  if (status === 422) {
    return new PlatformRejectedError(platform, `${platform} refused the post: ${said}`, options);
  }
  if (status === 400 && (reason === 'invalid_grant' || type === 'OAuthException' || code === 190)) {
    return new PlatformAuthError(platform, `${platform} did not accept the token: ${said}`, options);
  }
  return new PlatformRequestError(platform, `${platform} answered ${status}: ${said}`, options);
}

// The credential checks each adapter runs before it will be used at all. A
// missing credential is a setup problem, so it is a config error and it stops
// the process instead of waiting for a slot to fail.
export function requireEnv(env, name) {
  const value = env?.[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`set ${name} in the environment, or set that account back to "publisher": "reminder"`);
  }
  return value.trim();
}
