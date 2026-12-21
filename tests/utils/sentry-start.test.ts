import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { queuedErrors, startSentry } from '../../src/lib/sentry.ts';

class FakeErrorEvent extends Event {
  constructor(readonly error: unknown) {
    super('error');
  }
}

function withGlobals(overrides: Record<string, unknown>, run: () => void): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = Object.fromEntries(Object.keys(overrides).map(key => [key, globals[key]]));
  Object.assign(globals, overrides);
  try {
    run();
  } finally {
    Object.assign(globals, saved);
  }
}

test('queued events hand over what they threw, minus cross-origin errors with nothing inside', () => {
  withGlobals({ ErrorEvent: FakeErrorEvent }, () => {
    const thrown = new Error('before load');
    const rejection = Object.assign(new Event('unhandledrejection'), { reason: 'rejected' });
    assert.deepEqual(queuedErrors([new FakeErrorEvent(thrown), new FakeErrorEvent(null), rejection]), [
      thrown,
      'rejected'
    ]);
  });
});

test('startSentry stops the early queue so the SDK alone reports from then on', () => {
  const removed: string[] = [];
  withGlobals(
    {
      ErrorEvent: FakeErrorEvent,
      location: { origin: 'https://ciphermaniac.com' },
      removeEventListener: (type: string) => removed.push(type)
    },
    () => startSentry([], () => undefined)
  );
  assert.deepEqual(removed, ['error', 'unhandledrejection']);
});
