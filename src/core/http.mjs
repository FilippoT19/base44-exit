import { setTimeout as wait } from 'node:timers/promises';

import { Failure } from './errors.mjs';

/** Answers that usually go away by themselves. */
const WORTH_ANOTHER_TRY = new Set([429, 500, 502, 503, 504]);
const IN_WORDS = {
  429: 'too many requests',
  500: 'an error on the other side',
  502: 'bad gateway',
  503: 'service unavailable',
  504: 'gateway timeout',
};

const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 30_000;
const LONGEST_RETRY_AFTER_MS = 120_000;
const MINUTE_MS = 60_000;

/**
 * Where a request went, for a message: the address without its query, its fragment and any user
 * name or password, because those are the parts that can hold a secret.
 *
 * @param {string|URL} url
 * @returns {string}
 */
export function placeOf(url) {
  try {
    const parsed = new URL(String(url));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'the address given';
  }
}

/** A key or a token can travel in a header when it is one line of plain ASCII. Anything else makes fetch refuse the request. */
export const canBeSent = (value) => typeof value === 'string' && /^[\x20-\x7e]+$/.test(value);

/**
 * A text the other side sent, made fit for a message: its first line, without control characters,
 * and no longer than `max` characters. Anything that is not a text gives ''.
 *
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function remoteText(value, max = 300) {
  if (typeof value !== 'string') return '';
  return value.trim().split(/\r?\n/)[0].replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, max).trim();
}

/** How long a Retry-After header asks to wait: seconds, or a date. `null` when it says nothing usable. */
function retryAfterMs(headers) {
  const raw = headers?.get('retry-after')?.trim() ?? '';
  if (/^\d+$/.test(raw)) return Math.min(Number(raw) * 1000, LONGEST_RETRY_AFTER_MS);
  // Only the shape HTTP uses ("Wed, 21 Oct 2026 07:28:00 GMT"): Date.parse alone reads far too much as a date.
  if (/^[A-Za-z]{3}, /.test(raw)) {
    const at = Date.parse(raw);
    if (!Number.isNaN(at)) return Math.min(Math.max(0, at - Date.now()), LONGEST_RETRY_AFTER_MS);
  }
  return null;
}

/** By default: every failed connection, every answer that came too late, and the statuses above. */
const worthAnotherTry = (outcome) => outcome.error !== undefined || WORTH_ANOTHER_TRY.has(outcome.status);

/**
 * One HTTP request, tried again with growing waits when the other side is busy or unreachable.
 * Redirects are not followed, so a header with a key in it never travels to another address: a
 * redirect comes back as an answer like any other.
 *
 * Messages name where the request went (see `placeOf`) and nothing else that was sent or received.
 *
 * @param {string|URL} url
 * @param {object} [options]
 * @param {string} [options.method]
 * @param {Record<string, string>} [options.headers]
 * @param {unknown} [options.body] a text and bytes are sent as they are; anything else as JSON
 * @param {number} [options.timeoutMs] how long one try may take
 * @param {number} [options.retries] how many more tries after the first
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @param {() => Promise<void>} [options.pacer] awaited before every try (see `createPacer`)
 * @param {(outcome: {status?: number, headers?: Headers, text?: string, error?: 'network'|'timeout'}) => boolean} [options.retryOn]
 *   says whether an outcome is worth another try; an answer it declines is handed back as it is
 * @returns {Promise<{status: number, headers: Headers, text: string, json: () => any}>}
 */
export async function request(url, {
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 60_000,
  retries = 5,
  fetch = globalThis.fetch,
  sleep = wait,
  pacer,
  retryOn = worthAnotherTry,
} = {}) {
  const place = placeOf(url);
  const sent = { ...headers };
  let payload = body;
  if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
    payload = JSON.stringify(body);
    if (!Object.keys(sent).some((name) => name.toLowerCase() === 'content-type')) sent['content-type'] = 'application/json';
  }

  for (let attempt = 0; ; attempt += 1) {
    if (pacer) await pacer();

    let outcome;
    try {
      const response = await fetch(url, { method, headers: sent, body: payload, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      outcome = { status: response.status, headers: response.headers, text: await response.text() };
    } catch (err) {
      const late = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      outcome = { error: late ? 'timeout' : 'network', cause: err };
    }

    const again = Boolean(retryOn(outcome));
    if (again && attempt < retries) {
      await sleep(retryAfterMs(outcome.headers) ?? Math.min(FIRST_WAIT_MS * 2 ** attempt, LONGEST_WAIT_MS));
      continue;
    }

    if (outcome.error === 'timeout') {
      const seconds = timeoutMs / 1000;
      throw Object.assign(new Failure(`${place} did not answer within ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`, {
        hint: 'Run the command again: it may have been a slow moment on the other side.',
        cause: outcome.cause,
      }), { code: 'timeout' });
    }
    if (outcome.error) {
      // Only a short code such as ECONNREFUSED is shown. The error's own text can repeat what was sent.
      const found = outcome.cause?.cause?.code ?? outcome.cause?.code;
      const code = typeof found === 'string' && /^[A-Z][A-Z0-9_]*$/.test(found) ? ` (${found})` : '';
      throw Object.assign(new Failure(`${place} could not be reached${code}.`, {
        hint: 'Check the address and that this computer is online, then run the command again.',
        cause: outcome.cause,
      }), { code: 'network' });
    }
    if (again) {
      const tries = attempt + 1;
      const words = IN_WORDS[outcome.status] ? ` (${IN_WORDS[outcome.status]})` : '';
      throw Object.assign(new Failure(`${place} answered ${outcome.status}${words}${tries === 1 ? '' : ` ${tries} times in a row`}.`, {
        hint: outcome.status === 429
          ? 'It is being asked too often. Wait a few minutes and run the command again.'
          : 'That is a problem on the other side. Wait a little and run the command again.',
      }), { status: outcome.status, code: 'http' });
    }

    const { status, text } = outcome;
    return {
      status,
      headers: outcome.headers,
      text,
      json() {
        try {
          return JSON.parse(text);
        } catch {
          throw Object.assign(new Failure(`${place} answered with something that is not JSON.`), { status, code: 'not_json' });
        }
      },
    };
  }
}

/**
 * A gate that lets at most `perMinute` callers through in any sixty seconds. Callers wait in line,
 * so it keeps its count when several requests run at once.
 *
 * @param {number} perMinute
 * @param {{now?: () => number, sleep?: (ms: number) => Promise<unknown>}} [options]
 * @returns {() => Promise<void>} resolves when the caller may go
 */
export function createPacer(perMinute, { now = Date.now, sleep = wait } = {}) {
  if (!Number.isInteger(perMinute) || perMinute < 1) {
    throw new TypeError('createPacer needs a whole number of requests a minute, 1 or more.');
  }
  /** when each of the last callers was let through, oldest first */
  const starts = [];
  let line = Promise.resolve();

  const turn = async () => {
    const at = now();
    while (starts.length > 0 && starts[0] <= at - MINUTE_MS) starts.shift();
    if (starts.length < perMinute) {
      starts.push(at);
      return;
    }
    // Full: go when the oldest is a minute old, and take its place. The list is kept by what was
    // planned, not by the clock, so a sleep that ends a moment early lets nobody through too soon.
    const pause = starts[0] + MINUTE_MS - at;
    await sleep(pause);
    starts.shift();
    starts.push(at + pause);
  };

  return () => {
    const mine = line.then(turn);
    line = mine.catch(() => {});
    return mine;
  };
}
