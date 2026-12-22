/**
 * The one way the City League source talks to other sites: a request at a
 * time, a gap between requests, a User-Agent that says who we are, and a
 * widening backoff on failure, or the wait the site asks for. Limitless and
 * pokemonproxies.com are both volunteer projects; we are guests on both.
 */

import { setTimeout as delay } from 'node:timers/promises';
import { MAX_WAIT_MS, retryAfterMs } from '../throttledFetch';

export const CITY_LEAGUES_USER_AGENT = 'ciphermaniac-city-leagues/1.0 (+https://ciphermaniac.com)';

interface PoliteFetchOptions {
  /** Least time between the start of one request and the next. Default 1500 ms. */
  minGapMs?: number;
  /** Attempts per URL. Default 4. */
  attempts?: number;
  /** First retry delay, doubled each retry. Default 2000 ms. */
  backoffMs?: number;
  /** Longest one attempt may take, its body included. Default 60 s. */
  timeoutMs?: number;
  /** Ends every request, wait and retry when it aborts. */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface PoliteFetcher {
  fetchText(url: string): Promise<string>;
  fetchBytes(url: string): Promise<Uint8Array>;
}

/** A 404 is an answer, not a blip: it is never retried. */
export class NotFoundError extends Error {
  constructor(url: string) {
    super(`Not found: ${url}`);
    this.name = 'NotFoundError';
  }
}

/** A refusal, with the wait the site asked for when it named one. */
class RefusedError extends Error {
  constructor(
    url: string,
    status: number,
    readonly waitMs: number
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

/**
 * A fetcher that serialises every request it makes and spaces them out.
 * @param options - Gap, retry and test seams
 * @returns Text and byte fetchers sharing one queue
 */
export function createPoliteFetcher(options: PoliteFetchOptions = {}): PoliteFetcher {
  const minGapMs = options.minGapMs ?? 1500;
  const attempts = options.attempts ?? 4;
  const backoffMs = options.backoffMs ?? 2000;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const { signal } = options;
  const sleep = options.sleep ?? (ms => delay(ms, undefined, { signal }));
  const now = options.now ?? Date.now;
  let lastStart = Number.NEGATIVE_INFINITY;
  let queue: Promise<unknown> = Promise.resolve();

  async function once<T>(url: string, read: (response: Response) => Promise<T>): Promise<T> {
    const wait = lastStart + minGapMs - now();
    if (wait > 0) {
      await sleep(wait);
    }
    lastStart = now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': CITY_LEAGUES_USER_AGENT },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (response.status === 404) {
      throw new NotFoundError(url);
    }
    if (!response.ok) {
      throw new RefusedError(url, response.status, retryAfterMs(response) ?? 0);
    }
    return read(response);
  }

  async function withRetries<T>(url: string, read: (response: Response) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await once(url, read);
      } catch (error) {
        const asked = error instanceof RefusedError ? error.waitMs : 0;
        if (error instanceof NotFoundError) {
          throw error;
        }
        if (attempt >= attempts || asked > MAX_WAIT_MS) {
          throw new Error(`Gave up on ${url} after ${attempt} attempts: ${String(error)}`, { cause: error });
        }
        await sleep(Math.max(asked, backoffMs * 2 ** (attempt - 1)));
      }
    }
  }

  // Chained so concurrent callers still go one at a time.
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  }

  return {
    fetchText: url => enqueue(() => withRetries(url, response => response.text())),
    fetchBytes: url => enqueue(() => withRetries(url, async response => new Uint8Array(await response.arrayBuffer())))
  };
}
