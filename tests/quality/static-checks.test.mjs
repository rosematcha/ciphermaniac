import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintSteps } from '../../scripts/quality/static-checks.mjs';

// The files and patterns each step hands ESLint, after its options.
const targets = steps =>
  steps.map(({ label, commands: [[, args]] }) => [label, args.slice(args.indexOf('--no-warn-ignored') + 1)]);

test('the full lint runs one ESLint process per tsconfig over the same targets as before', () => {
  assert.deepEqual(targets(lintSteps('all')), [
    ['lint frontend', ['src', 'shared']],
    ['lint backend', ['functions']],
    ['lint node', ['scripts', 'tests', '.github/scripts', '*.config.mjs', '*.config.ts', '.dependency-cruiser.cjs']]
  ]);
});

test('listed files go to the process of the tsconfig that owns them, and empty groups are left out', () => {
  assert.deepEqual(targets(lintSteps(['src/a.tsx', 'tests/b.test.ts', 'vite.config.ts', 'shared/c.ts'])), [
    ['lint frontend', ['src/a.tsx', 'shared/c.ts']],
    ['lint node', ['tests/b.test.ts', 'vite.config.ts']]
  ]);
});
