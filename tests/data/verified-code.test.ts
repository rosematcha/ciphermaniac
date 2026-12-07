import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertVerifiedCode,
  ciRunPath,
  getVerificationState,
  verificationAttempts
} from '../../.github/scripts/require-verified-code';

const sha = 'a'.repeat(40);
const successfulChecks = ['quality-gates', 'lighthouse'].map(name => ({
  name,
  conclusion: 'success',
  // eslint-disable-next-line camelcase -- GitHub's Checks API field name
  head_sha: sha
}));

test('deployment accepts the current main commit only after both required checks pass', () => {
  assert.doesNotThrow(() => assertVerifiedCode(sha, sha, successfulChecks));
  assert.throws(() => assertVerifiedCode(sha, 'b'.repeat(40), successfulChecks), /obsolete/);
  assert.throws(() => assertVerifiedCode(sha, sha, successfulChecks.slice(0, 1)), /lighthouse/);
  assert.throws(
    () =>
      assertVerifiedCode(
        sha,
        sha,
        successfulChecks.map(check => ({ ...check, conclusion: 'failure' }))
      ),
    /quality-gates/
  );
});

test('verification distinguishes checks that are pending from checks that failed', () => {
  assert.equal(getVerificationState(sha, sha, successfulChecks), 'success');
  assert.equal(getVerificationState(sha, sha, successfulChecks.slice(0, 1)), 'pending');
  assert.equal(
    getVerificationState(
      sha,
      sha,
      successfulChecks.map(check => ({ ...check, conclusion: check.name === 'lighthouse' ? 'failure' : 'success' }))
    ),
    'failure'
  );
});

test('checks are read from the CI workflow run on main, which other workflows cannot crowd out', () => {
  const url = new URL(ciRunPath('owner/repo', sha), 'https://api.github.com/');
  assert.equal(url.pathname, '/repos/owner/repo/actions/workflows/quality-gates.yml/runs');
  assert.equal(url.searchParams.get('head_sha'), sha);
  assert.equal(url.searchParams.get('branch'), 'main');
});

test('inside the writer lock the check looks once; elsewhere it waits for CI', () => {
  assert.equal(verificationAttempts(['--once']), 1);
  assert.equal(verificationAttempts([]), 100);
});
