// One HTTP call, one parsed answer, one classified failure. Adapters never read
// a status code themselves, so every platform failure lands in the same shape.

import { PlatformUnavailableError, errorForResponse } from './errors.js';

export async function request(platform, fetchImpl, url, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, options);
  } catch (error) {
    throw new PlatformUnavailableError(platform, `could not reach the platform: ${error.message}`);
  }
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  let body = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    throw errorForResponse(platform, response, body, text);
  }
  return { body, text, response };
}

export async function requestJson(platform, fetchImpl, url, options = {}) {
  const { body } = await request(platform, fetchImpl, url, options);
  return body;
}
