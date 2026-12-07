import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { requireEnv } from './lib/env';

/** A job of the CI workflow's run, as the Actions API lists it. */
interface CheckRun {
  name: string;
  conclusion: string | null;
  head_sha: string;
}

type VerificationState = 'failure' | 'pending' | 'success';

const REQUIRED_CHECKS = ['quality-gates', 'lighthouse'];
const CI_WORKFLOW = 'quality-gates.yml';

export function getVerificationState(sha: string, mainSha: string, checks: CheckRun[]): VerificationState {
  if (sha !== mainSha) {
    return 'failure';
  }
  let pending = false;
  for (const name of REQUIRED_CHECKS) {
    const check = checks.find(run => run.name === name && run.head_sha === sha);
    if (!check?.conclusion) {
      pending = true;
    } else if (check.conclusion !== 'success') {
      return 'failure';
    }
  }
  return pending ? 'pending' : 'success';
}

export function assertVerifiedCode(sha: string, mainSha: string, checks: CheckRun[]): void {
  if (sha !== mainSha) {
    throw new Error('Refusing to deploy an obsolete or non-main commit');
  }
  for (const name of REQUIRED_CHECKS) {
    const check = checks.find(run => run.name === name && run.head_sha === sha);
    if (check?.conclusion !== 'success') {
      throw new Error(`${name} has not passed for ${sha}`);
    }
  }
}

// Read from the CI workflow's own run, not the commit's check runs: every scheduled workflow adds a
// check suite to main's head, and GitHub lists checks from only the newest 1,000 suites, so after a
// few quiet days on main the CI checks drop out of view and every deploy waits until it times out.
export function ciRunPath(repository: string, sha: string): string {
  return `repos/${repository}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&branch=main&per_page=1`;
}

function api<T>(path: string): T {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 })) as T;
}

/** The jobs of the latest attempt of CI's newest run on main for the commit, or none before it starts. */
function ciJobs(repository: string, sha: string): CheckRun[] {
  const [run] = api<{ workflow_runs: { id: number }[] }>(ciRunPath(repository, sha)).workflow_runs;
  return run ? api<{ jobs: CheckRun[] }>(`repos/${repository}/actions/runs/${run.id}/jobs?filter=latest`).jobs : [];
}

/**
 * How many times to look. `--once` is for callers already holding the R2 writer lock: checks that
 * are not finished there are a failure, not something to wait out while every other writer queues.
 */
export function verificationAttempts(argv: readonly string[]): number {
  return argv.includes('--once') ? 1 : 100;
}

async function main(): Promise<void> {
  const repository = requireEnv('GITHUB_REPOSITORY');
  const sha = requireEnv('GITHUB_SHA');
  const attempts = verificationAttempts(process.argv.slice(2));
  for (let attempt = 0; attempt < attempts; attempt++) {
    const head = api<{ sha: string }>(`repos/${repository}/commits/main`);
    const checks = ciJobs(repository, sha);
    const state = getVerificationState(sha, head.sha, checks);
    if (state === 'success') {
      console.log(`Verified quality and performance checks for ${sha}`);
      return;
    }
    if (state === 'failure') {
      assertVerifiedCode(sha, head.sha, checks);
    }
    if (attempt === attempts - 1) {
      throw new Error(`${attempts === 1 ? 'Checks are not finished' : 'Timed out waiting for checks'} on ${sha}`);
    }
    if (attempt === 0) {
      console.log(`Waiting for quality and performance checks on ${sha}`);
    }
    await setTimeout(15_000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
