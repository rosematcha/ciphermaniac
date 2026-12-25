import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/quality-gates.yml');

test('CI runs every part of npm run verify', () => {
  const { scripts } = JSON.parse(read('package.json')) as { scripts: { verify: string } };
  for (const command of scripts.verify.split(' && ')) {
    assert.match(workflow, new RegExp(`^ +- run: ${command}( -- .*)?$`, 'm'), `quality-gates.yml runs "${command}"`);
  }
});

test('every CI job feeds a check main requires', () => {
  const jobs = [...workflow.split('\njobs:\n')[1].matchAll(/^ {2}([\w-]+):$/gm)].map(match => match[1]);
  for (const job of jobs.filter(name => !['already-passed', 'quality-gates', 'lighthouse', 'deploy'].includes(name))) {
    assert.ok(workflow.includes(`needs.${job}.result`), `a failed ${job} job blocks the deploy`);
  }
});

test('CI checks every Lighthouse page', () => {
  const config = JSON.parse(read('.lighthouserc.json')) as { ci: { collect: { url: string[] } } };
  const pages = /page: \[(.*)\]/
    .exec(workflow)?.[1]
    .split(', ')
    .map(page => page.replaceAll("'", ''));
  assert.deepEqual(
    pages,
    config.ci.collect.url.map(url => new URL(url).pathname.slice(1))
  );
});
