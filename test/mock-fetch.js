// A stand-in for fetch that answers from a list of recorded steps and keeps what
// it was asked, so an adapter can be tested without touching a real platform.

export function mockFetch(steps) {
  const calls = [];
  let index = 0;
  const impl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    if (!step) {
      throw new Error(`unexpected fetch: ${url}`);
    }
    if (typeof step === 'function') {
      return step(url, options);
    }
    const { status = 200, body = null, headers = {} } = step;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
      text: async () => (body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
  impl.calls = calls;
  return impl;
}

export const FIXTURES = {
  instagramContainer: { id: '17889612345678901' },
  instagramFinished: { status_code: 'FINISHED', status: 'Finished' },
  instagramPublished: { id: '17912345678901234' },
  instagramContainerError: { status_code: 'ERROR', status: 'Error: the image could not be fetched' },
  instagramExpiredToken: {
    error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190, error_subcode: 463 },
  },
  telegramSent: { ok: true, result: { message_id: 42, chat: { id: -1001234567890 }, date: 1765500000 } },
  telegramRateLimited: { ok: false, error_code: 429, description: 'Too Many Requests: retry after 30', parameters: { retry_after: 30 } },
  telegramNoRights: { ok: false, error_code: 403, description: 'Forbidden: bot is not a member of the channel chat' },
  linkedInUpload: { value: { uploadUrl: 'https://api.linkedin.com/mediaUpload/C5abc/0?token=1', image: 'urn:li:image:C5abc' } },
  linkedInPost: { id: 'urn:li:share:7000000000000000000' },
  linkedInNoScope: { status: 403, serviceErrorCode: 100, code: 'ACCESS_DENIED', message: 'Not enough permissions to access: rest/posts' },
  youTubeVideo: { kind: 'youtube#video', id: 'abc123VIDEO', snippet: { title: 'A caption' } },
  youTubeQuota: {
    error: {
      code: 403,
      message: 'The request cannot be completed because you have exceeded your quota.',
      errors: [{ reason: 'quotaExceeded', domain: 'youtube.quota', message: 'quota exceeded' }],
    },
  },
};
