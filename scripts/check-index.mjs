import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inCoverageScope } from './quality/changed-coverage.mjs';
import { commitPlan } from './quality/commit-plan.mjs';
import { affectedFiles, importersOf, readSources } from './quality/import-graph.mjs';
import { checkoutIndex } from './quality/index-snapshot.mjs';
import { runSteps, stopOnInterrupt } from './quality/run-steps.mjs';
import { staticSteps } from './quality/static-checks.mjs';

const windows = process.platform === 'win32';
const npx = windows ? 'npx.cmd' : 'npx';
const npm = windows ? 'npm.cmd' : 'npm';
const testFile = /^tests\/(?!e2e\/|mobile\/|perf\/).*\.test\.(?:ts|mjs)$/;
const node = process.execPath;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// Trees that already passed, so amending a message or retrying a rejected one checks nothing twice.
const passedFile = join(resolve(git('rev-parse', '--git-common-dir')), 'verified-trees');
const passed = existsSync(passedFile) ? readFileSync(passedFile, 'utf8').split('\n') : [];
const installed = git('hash-object', 'node_modules/.package-lock.json');
const keyOf = tree => `${tree} ${process.version} ${installed}`;

/**
 * The commit to compare with: HEAD when its own tree passed, else where the
 * branch left main, since a rebase or cherry-pick runs no hook. Null without either.
 */
function comparisonBase() {
  try {
    return passed.includes(keyOf(git('rev-parse', 'HEAD^{tree}'))) ? 'HEAD' : git('merge-base', 'HEAD', 'origin/main');
  } catch {
    return null;
  }
}

/** The paths that differ between `base` and the staged tree. */
const stagedFiles = base =>
  git('diff', '--cached', '--name-only', '--no-renames', '-z', base).split('\0').filter(Boolean);

const step = (label, ...commands) => ({ label, commands });
const build = step('the build and bundle budget', [npm, ['run', 'verify:build']]);
const functionsBundle = step('the Functions bundle', [npm, ['run', 'check:functions']]);
const python = step('python tests', [npm, ['run', 'test:python']]);

const pages = step('every page in a browser', [
  npx,
  ['playwright', 'test', 'pages.spec', '--config', 'playwright.local.config.ts']
]);

function fullSteps() {
  return [...staticSteps(), step('node tests with coverage', [npm, ['run', 'verify:tests']]), build, pages];
}

/** The related node tests as `node` arguments. */
const relatedTests = tests => ['--test', '--import', 'tsx', ...tests];

function testSteps(plan) {
  if (plan.tests === 'all') {
    return [step('node tests with coverage', [npm, ['run', 'verify:tests']])];
  }
  if (!plan.coverage) {
    return plan.tests.length > 0
      ? [step(`${plan.tests.length} related node test files`, [node, relatedTests(plan.tests)])]
      : [];
  }
  // With no related tests, c8 still reports every in-scope file at 0%, so a
  // changed module nothing tests fails the changed-line check as it would in CI.
  const run = plan.tests.length > 0 ? relatedTests(plan.tests) : ['-e', '0'];
  return [
    step(
      `${plan.tests.length} related node test files and changed-line coverage`,
      [npx, ['c8', '--reporter=json', '--reporter=text-summary', node, ...run]],
      [npm, ['run', 'coverage:check:changed']]
    )
  ];
}

/** The text at `base` of each changed file that it has. */
function previousSources(changed, base) {
  const previous = new Map();
  for (const file of changed) {
    try {
      previous.set(file, execFileSync('git', ['show', `${base}:${file}`], { encoding: 'utf8', stdio: 'pipe' }));
    } catch {
      // The commit adds it.
    }
  }
  return previous;
}

/** The bundles a commit can break; the full build bundles the Functions too. */
function buildSteps(plan) {
  if (plan.build) {
    return [build];
  }
  return plan.functions ? [functionsBundle] : [];
}

/** Two unused ports, so the page check never meets another checkout's servers. */
async function freePorts() {
  const servers = [createServer(), createServer()];
  await Promise.all(servers.map(server => once(server.listen(0, '127.0.0.1'), 'listening')));
  const ports = servers.map(server => String(server.address().port));
  servers.forEach(server => server.close());
  return { E2E_FIXTURE_PORT: ports[0], E2E_PREVIEW_PORT: ports[1] };
}

function incrementalSteps(directory, changed, base) {
  const sources = readSources(directory);
  const scope = JSON.parse(readFileSync(join(directory, '.c8rc.json'), 'utf8'));
  const plan = commitPlan({
    changed,
    affected: affectedFiles(changed, importersOf(sources)),
    sources,
    previous: previousSources(changed, base),
    tests: [...sources.keys()].filter(file => testFile.test(file)).sort(),
    inCoverageScope: file => inCoverageScope(file, scope)
  });
  // The full node run includes the python tests.
  const pythonSteps = plan.python && plan.tests !== 'all' ? [python] : [];
  const pageSteps = plan.pages ? [pages] : [];
  return [...staticSteps(plan.lint), ...testSteps(plan), ...pythonSteps, ...buildSteps(plan), ...pageSteps];
}

const key = keyOf(git('write-tree'));
if (process.env.VERIFY_FULL !== '1' && passed.includes(key)) {
  console.log('This exact tree already passed (VERIFY_FULL=1 checks it again).');
  process.exit(0);
}

const directory = mkdtempSync(join(tmpdir(), 'ciphermaniac-commit-'));
// An interrupted hook stops its checks and removes the staged tree, as a finished one does.
stopOnInterrupt(() => rmSync(directory, { recursive: true, force: true }));
try {
  checkoutIndex(process.cwd(), directory);
  const base = process.env.VERIFY_FULL === '1' ? null : comparisonBase();
  const changed = base && stagedFiles(base);
  console.log(
    changed ? 'Verifying the staged tree (VERIFY_FULL=1 runs everything)...' : 'Verifying the staged tree in full...'
  );
  const localVariables = new Set(
    execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split('\n')
  );
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !localVariables.has(key)));
  const steps = changed ? incrementalSteps(directory, changed, base) : fullSteps();
  const env = { ...environment, ...(await freePorts()), QUALITY_BASE: base ?? 'HEAD' };
  process.exitCode = await runSteps(steps, { cwd: directory, env });
  if (process.exitCode === 0) {
    appendFileSync(passedFile, `${key}\n`);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
