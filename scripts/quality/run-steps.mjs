import { spawn } from 'node:child_process';
import { constants } from 'node:os';

const windows = process.platform === 'win32';
// Each running command, with a promise of its exit status.
const running = new Map();
let stopping = false;

/**
 * Run one command with its output collected into `output`; resolves to the exit
 * status. It leads its own process group, so stopping it reaches what it started.
 */
function runCommand([command, args], options, output) {
  const child = spawn(command, args, {
    ...options,
    shell: windows,
    detached: !windows,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = new Promise(resolve => {
    child.stdout.on('data', chunk => output.push(chunk));
    child.stderr.on('data', chunk => output.push(chunk));
    child.once('error', error => {
      output.push(Buffer.from(`${error.message}\n`));
      resolve(1);
    });
    child.once('close', code => resolve(code ?? 1));
  });
  running.set(child, exited);
  return exited.finally(() => running.delete(child));
}

/** Run a step's commands in order, stopping at the first failure; print its output only if it failed. */
async function runStep({ label, commands }, options) {
  const started = performance.now();
  const output = [];
  let status = 0;
  for (const command of commands) {
    status = stopping ? 1 : await runCommand(command, options, output);
    if (status !== 0) {
      break;
    }
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (stopping) {
    return status || 1;
  }
  if (status === 0) {
    console.log(`passed ${label} (${seconds} s)`);
  } else {
    console.error(`\nfailed ${label} (${seconds} s)`);
    process.stderr.write(Buffer.concat(output));
  }
  return status;
}

/**
 * Run every step at once. A step is `{ label, commands }`, where each command is
 * `[executable, args]` and runs after the one before it passes. Resolves to the
 * first failing status, or 0 when every step passed.
 */
export async function runSteps(steps, options) {
  const statuses = await Promise.all(steps.map(step => runStep(step, options)));
  return statuses.find(status => status !== 0) ?? 0;
}

/** Send `signal` to every command still running and what it started; resolves once they have all exited. */
export function stopSteps(signal) {
  stopping = true;
  const exits = [...running].map(([child, exited]) => {
    try {
      process.kill(windows ? child.pid : -child.pid, signal);
    } catch {
      // It exited, or never started.
    }
    return exited;
  });
  return Promise.all(exits);
}

/**
 * On an interrupt or hangup, stop every command, run `cleanup`, and exit with
 * the signal's status. The commands lead their own process groups, so the
 * terminal's signal reaches them only through this.
 */
export function stopOnInterrupt(cleanup = () => {}) {
  // A repeated signal while stopping is ignored, so cleanup still runs.
  const stop = signal => {
    if (stopping) {
      return;
    }
    void stopSteps(signal).then(() => {
      cleanup();
      process.exit(128 + constants.signals[signal]);
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, stop);
  }
}
