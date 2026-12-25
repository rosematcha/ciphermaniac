import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitPlan } from '../../scripts/quality/commit-plan.mjs';

const tests = ['tests/api/stores.test.ts', 'tests/quality/x.test.mjs'];

const pick = ({ build, lint, tests: selected, coverage }) => ({ build, lint, tests: selected, coverage });

function plan(changed, affected = changed, inCoverageScope = () => false, sources = undefined) {
  const modules = sources ?? new Map(affected.map(file => [file, '']));
  return commitPlan({ changed, affected: new Set(affected), sources: modules, tests, inCoverageScope });
}

test('a page stylesheet builds and runs no node tests', () => {
  const css = 'src/styles/pages/tournament-console.css';
  assert.deepEqual(pick(plan([css], [css, 'src/pages/tournaments/Console.tsx'])), {
    build: true,
    lint: ['src/pages/tournaments/Console.tsx'],
    tests: [],
    coverage: false
  });
});

test('a changed spec needs neither a build nor node tests', () => {
  assert.deepEqual(pick(plan(['tests/e2e/stores.spec.ts'])), {
    build: false,
    lint: ['tests/e2e/stores.spec.ts'],
    tests: [],
    coverage: false
  });
});

test('a backend change runs the tests that import it and checks its coverage', () => {
  const changed = ['functions/api/stores.ts'];
  assert.deepEqual(pick(plan(changed, [...changed, 'tests/api/stores.test.ts'], () => true)), {
    build: false,
    lint: ['functions/api/stores.ts', 'tests/api/stores.test.ts'],
    tests: ['tests/api/stores.test.ts'],
    coverage: true
  });
});

test('a test-only change runs that test without measuring coverage', () => {
  const changed = ['tests/api/stores.test.ts'];
  assert.deepEqual(pick(plan(changed)), { build: false, lint: changed, tests: changed, coverage: false });
});

test('an untested in-scope change still runs the coverage check', () => {
  const result = plan(['functions/api/new.ts'], ['functions/api/new.ts'], () => true);
  assert.deepEqual(result.tests, []);
  assert.equal(result.coverage, true);
});

test('shared files run every node test', () => {
  for (const file of ['package.json', 'tsconfig.json']) {
    assert.deepEqual(pick(plan([file])), { build: true, lint: 'all', tests: 'all', coverage: false });
  }
  assert.equal(plan(['tests/fixtures/e2e/reports/a.json']).tests, 'all');
  assert.equal(plan(['config/d1/tournaments.sql']).tests, 'all');
});

test('a quality limit builds and lints without running the node tests', () => {
  const result = plan(['config/quality/bundle-budgets.json']);
  assert.deepEqual([result.build, result.lint, result.tests], [true, 'all', []]);
});

test('files that tests read by path run every node test', () => {
  const read = ['static/sw.js', '.github/scripts/data/set-catalog.json', 'shared/pokemon/sprites.json'];
  for (const file of [...read, '.github/workflows/daily-data.yml']) {
    assert.equal(plan([file]).tests, 'all', file);
  }
  assert.deepEqual(plan(['.github/workflows/daily-data.yml']).lint, []);
});

test('the test that scans every source file always runs', () => {
  const guard = 'tests/shared/card-uid-construction-guard.test.ts';
  const inputs = { changed: ['DESIGN.md'], affected: new Set(), sources: new Map(), inCoverageScope: () => false };
  assert.deepEqual(commitPlan({ ...inputs, tests: [guard] }).tests, [guard]);
});

test('producer scripts run the python tests, and Functions get their bundle checked', () => {
  assert.equal(plan(['.github/scripts/update-prices.py']).python, true);
  assert.equal(plan(['functions/api/stores.ts']).functions, true);
});

test('docs-only changes run neither tests nor build', () => {
  assert.deepEqual(pick(plan(['DESIGN.md'])), { build: false, lint: [], tests: [], coverage: false });
});

test('ESLint takes every file when a change reaches files that do not import it', () => {
  const changes = [
    'eslint.config.mjs',
    'scripts/quality/maintainability.mjs',
    'config/quality/maintainability.json',
    'src/locales/en.json',
    'types/env.d.ts',
    'shared/cardTypes.d.ts'
  ];
  for (const file of changes) {
    assert.equal(plan([file]).lint, 'all', file);
  }
  assert.equal(plan(['src/lib/gone.ts'], ['src/lib/gone.ts'], () => false, new Map()).lint, 'all', 'deleted');
  const globals = new Map([['src/lib/clerk.ts', 'declare global {\n  interface Window {}\n}']]);
  assert.equal(plan(['src/lib/clerk.ts'], ['src/lib/clerk.ts'], () => false, globals).lint, 'all', 'declare global');
  const removed = commitPlan({
    changed: ['src/lib/clerk.ts'],
    affected: new Set(['src/lib/clerk.ts']),
    sources: new Map([['src/lib/clerk.ts', 'export {};']]),
    previous: globals,
    tests,
    inCoverageScope: () => false
  });
  assert.equal(removed.lint, 'all', 'a declaration the commit removes');
});

test('a change that can reach a page opens every page', () => {
  const reaches = ['src/styles/global.css', 'shared/format.ts', 'static/sw.js', 'index.html', 'package.json'];
  for (const file of [...reaches, 'tests/fixtures/e2e/upcoming.json', 'tests/e2e/pages.spec.ts']) {
    assert.equal(plan([file]).pages, true, file);
  }
  for (const file of ['functions/api/stores.ts', 'tests/e2e/draft.spec.ts', '.github/scripts/build-loop.ts']) {
    assert.equal(plan([file]).pages, false, file);
  }
});
