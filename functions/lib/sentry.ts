/**
 * Error reporting for Pages Functions (Sentry project ciphermaniac-functions).
 *
 * The `api`, `cards` and `archetype` folders mount it from their `_middleware.ts`.
 * A root middleware would route every static asset through a Function, and the
 * image proxies catch their own errors, so they stay out. The export is not named
 * `onRequest`: Pages would make this file a public route. With no `SENTRY_DSN`
 * secret the SDK never loads.
 * It samples 5% of requests for tracing to stay inside the free quota.
 * @module functions/lib/sentry
 */

import { captureConsoleIntegration, sentryPagesPlugin } from '@sentry/cloudflare';
import { scrubEvent } from '../../shared/sentryScrub.js';

interface SentryEnv {
  SENTRY_DSN?: string;
  ENVIRONMENT?: string;
}

interface MiddlewareContext {
  request: Request;
  env: SentryEnv;
  next: () => Promise<Response>;
}

const plugin = sentryPagesPlugin<SentryEnv>(({ env }) => ({
  dsn: env.SENTRY_DSN,
  environment: env.ENVIRONMENT ?? 'development',
  tracesSampleRate: 0.05,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
    stackFrameVariables: false
  },
  // Sign-in and email providers get no trace headers from us.
  tracePropagationTargets: [],
  // Handlers that catch a failure and answer with an error page log it with console.error.
  integrations: [captureConsoleIntegration({ levels: ['error'] })],
  // A visitor leaving mid-request is not a bug. Timeouts (AbortError) are, so they report.
  ignoreErrors: [/Network connection lost/],
  beforeBreadcrumb: crumb => (crumb.category === 'console' ? null : crumb),
  beforeSend: scrubEvent,
  beforeSendSpan: scrubEvent
}));

/**
 * Reports thrown and console.error-logged failures when a DSN is configured; otherwise passes straight through.
 * The SDK gets a bare copy of the request: headers and `cf` hold the visitor's browser, time zone and
 * cookies, and trace headers any caller can forge would override the sample rate. Routes get the original.
 */
export function sentryMiddleware(context: MiddlewareContext): Promise<Response> {
  const { env, next, request } = context;
  return env.SENTRY_DSN
    ? plugin({ ...context, request: new Request(request.url, { method: request.method }) })
    : next();
}
