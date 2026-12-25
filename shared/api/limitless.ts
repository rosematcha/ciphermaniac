const LIMITLESS_API_BASE = 'https://play.limitlesstcg.com/api/';

export interface LimitlessEnv {
  LIMITLESS_API_KEY?: string;
  [key: string]: unknown;
}

interface LimitlessOptions {
  env?: LimitlessEnv;
  searchParams?: Record<string, string | number | undefined | null>;
  fetchOptions?: RequestInit;
}

type LimitlessError = Error & { status?: number; body?: string };

function buildLimitlessUrl(pathname: string, searchParams: LimitlessOptions['searchParams'] = {}): URL {
  const url = new URL(pathname.replace(/^\/+/, ''), LIMITLESS_API_BASE);
  for (const [key, value] of Object.entries(searchParams)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

/** The response's JSON; throws, with the start of the body, on any other answer. */
async function readJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json') || contentType.includes('text/json');

  if (!response.ok) {
    console.warn('[Limitless] Non-ok response', { status: response.status, url: response.url, contentType });
    const bodyPreview = await response.text();
    const error: LimitlessError = new Error(`Limitless API request failed with ${response.status}`);
    error.status = response.status;
    error.body = bodyPreview.slice(0, 400);
    throw error;
  }

  if (!isJson) {
    console.warn('[Limitless] Unexpected content type response', {
      status: response.status,
      url: response.url,
      contentType
    });
    const textPreview = await response.text();
    const error: LimitlessError = new Error(`Limitless API returned unexpected content-type: ${contentType}`);
    error.status = 500;
    error.body = textPreview.slice(0, 400);
    throw error;
  }

  return response.json();
}

/** The caller's headers plus the key, which only ever travels in a header, never in the address. */
function requestHeaders(apiKey: string, own: RequestInit['headers']): Headers {
  const headers = new Headers(own);
  if (!headers.has('X-Access-Key')) {
    headers.set('X-Access-Key', apiKey);
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  return headers;
}

export async function fetchLimitlessJson(pathname: string, options: LimitlessOptions = {}): Promise<unknown> {
  const { env, searchParams, fetchOptions } = options;
  const apiKey = env?.LIMITLESS_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Limitless API key not configured. Set LIMITLESS_API_KEY in .env and Cloudflare environment.');
  }

  const url = buildLimitlessUrl(pathname, searchParams);
  const headers = requestHeaders(apiKey, fetchOptions?.headers);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      ...fetchOptions,
      headers,
      // The caller's signal, when it has one, also covers the body.
      signal: fetchOptions?.signal ? AbortSignal.any([controller.signal, fetchOptions.signal]) : controller.signal
    });
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    if (err instanceof Error && err.name === 'AbortError') {
      const error: LimitlessError = new Error('Limitless API request timed out');
      error.status = undefined;
      throw error;
    }
    throw err;
  }
  clearTimeout(timeoutId);

  return readJson(response);
}
