import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSteps, stopSteps } from '../../scripts/quality/run-steps.mjs';

const node = (...code) => [process.execPath, ['-e', code.join(';')]];

test('runs the steps at once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'run-steps-test-'));
  try {
    // The first step waits for a file only the second step writes, so run in turn they would never finish.
    const wait = node(
      "const fs = require('node:fs')",
      'const end = Date.now() + 10000',
      "const poll = () => fs.existsSync('ready') ? process.exit(0) : Date.now() > end ? process.exit(1) : setTimeout(poll, 20)",
      'poll()'
    );
    const write = node("require('node:fs').writeFileSync('ready', '')");
    const status = await runSteps(
      [
        { label: 'waits', commands: [wait] },
        { label: 'writes', commands: [write] }
      ],
      { cwd: directory }
    );
    assert.equal(status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('fails with the output of the step that failed, and stops that step at its failing command', () => {
  const module = new URL('../../scripts/quality/run-steps.mjs', import.meta.url).href;
  const script = [
    `import { runSteps } from '${module}';`,
    'process.exitCode = await runSteps([',
    `  { label: 'quiet', commands: [[process.execPath, ['-e', 'console.log("hidden")']]] },`,
    `  { label: 'loud', commands: [[process.execPath, ['-e', 'console.error("broken"); process.exit(3)']], [process.execPath, ['-e', 'console.log("never")']]] }`,
    ']);'
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(result.status, 3);
  assert.match(result.stdout, /passed quiet/);
  assert.doesNotMatch(result.stdout, /hidden|never/);
  assert.match(result.stderr, /failed loud[^\n]*\nbroken/);
});

test('stops the commands still running', async () => {
  const started = Date.now();
  const running = runSteps([{ label: 'sleeps', commands: [node('setTimeout(() => {}, 30000)')] }], {});
  setTimeout(() => stopSteps('SIGTERM'), 200);
  assert.notEqual(await running, 0);
  assert.ok(Date.now() - started < 10000);
});
