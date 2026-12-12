#!/usr/bin/env tsx
/**
 * Repository metadata consistency check.
 *
 * Documentation and machine-readable repo state drift silently: a README table
 * advertises an npm script that was renamed, a workflow pins a Node major the
 * package no longer supports. Both are cheap to assert and expensive to notice
 * by eye, so they run in CI.
 *
 * Scope is deliberately narrow — facts that exist in two places and must agree.
 * Prose is not validated; that stays a human's job.
 *
 * Usage:
 *   npx tsx scripts/check-repo-metadata.ts          # report and exit non-zero on failure
 *   npx tsx scripts/check-repo-metadata.ts --quiet  # only print failures
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');

const failures: string[] = [];
const passes: string[] = [];

function check(name: string, run: () => string[] | void): void {
  let problems: string[];
  try {
    problems = run() ?? [];
  } catch (err) {
    problems = [`threw: ${err instanceof Error ? err.message : String(err)}`];
  }
  if (problems.length === 0) {
    passes.push(name);
    return;
  }
  for (const problem of problems) {
    failures.push(`${name}: ${problem}`);
  }
}

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(join(ROOT, relPath), 'utf8')) as T;
}

function readText(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

interface PackageJson {
  engines?: { node?: string };
  scripts?: Record<string, string>;
}

const pkg = readJson<PackageJson>('package.json');
const readme = readText('README.md');

/** Minimum supported Node major, from `engines.node` (the single source of truth). */
const supportedNodeMajor = (() => {
  const range = pkg.engines?.node ?? '';
  const match = range.match(/(\d+)/);
  if (!match) {
    throw new Error(`package.json engines.node is missing or unparseable: ${JSON.stringify(range)}`);
  }
  return Number(match[1]);
})();

// ---------------------------------------------------------------------------
// Documentation vs package.json
// ---------------------------------------------------------------------------

check('npm scripts named in README exist', () => {
  const scripts = pkg.scripts ?? {};
  const referenced = new Set<string>();
  for (const match of readme.matchAll(/`npm (?:run )?([a-z][a-z0-9:-]*)`/g)) {
    referenced.add(match[1]);
  }
  // `npm test` and `npm install` are npm builtins, not package scripts.
  referenced.delete('install');
  return [...referenced]
    .filter(name => name !== 'test' && !(name in scripts))
    .sort()
    .map(name => `README references \`npm run ${name}\` but package.json has no such script`);
});

check('README Node requirement matches package.json engines', () => {
  const problems: string[] = [];
  const prose = readme.match(/(?:Requires|need) Node (\d+)/);
  if (!prose) {
    problems.push('README has no "need Node <major>" line');
  } else if (Number(prose[1]) !== supportedNodeMajor) {
    problems.push(`README says Node ${prose[1]}+ but package.json engines.node requires ${supportedNodeMajor}+`);
  }
  const badge = readme.match(/img\.shields\.io\/badge\/node-[^-]*?(\d+)-/);
  if (badge && Number(badge[1]) !== supportedNodeMajor) {
    problems.push(`README badge says Node ${badge[1]} but package.json engines.node requires ${supportedNodeMajor}+`);
  }
  return problems;
});

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

const WORKFLOW_DIR = join(ROOT, '.github/workflows');
const workflowFiles = readdirSync(WORKFLOW_DIR).filter(name => name.endsWith('.yml') || name.endsWith('.yaml'));

check('workflow node-version matches the supported Node major', () => {
  const problems: string[] = [];
  for (const file of workflowFiles) {
    const text = readFileSync(join(WORKFLOW_DIR, file), 'utf8');
    for (const match of text.matchAll(/node-version:\s*'?"?(\d+)/g)) {
      if (Number(match[1]) !== supportedNodeMajor) {
        problems.push(`${file} pins node-version ${match[1]}, expected ${supportedNodeMajor}`);
      }
    }
  }
  return problems;
});

check('script paths referenced by workflows exist', () => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const file of workflowFiles) {
    const text = readFileSync(join(WORKFLOW_DIR, file), 'utf8');
    for (const match of text.matchAll(/(?:^|[\s'"`([])((?:\.github\/)?scripts\/[\w./-]+\.(?:ts|mts|mjs|js|py))/gm)) {
      const path = match[1];
      const dedupeKey = `${file}::${path}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      if (!existsSync(join(ROOT, path))) {
        problems.push(`${file} references ${path}, which does not exist`);
      }
    }
  }
  return problems;
});

check('destructive workflows default to their safe mode', () => {
  // The workflows README states this convention; a convention nobody checks is
  // a suggestion. reset-labs-history shipped with dry_run defaulting to false
  // while deleting reports and re-scraping 54 events.
  // Tuples rather than an object literal: these are YAML input names, and an
  // object literal would trip the camelcase rule on every one of them.
  const SAFE_DEFAULT: Array<[name: string, safe: 'true' | 'false']> = [
    // "preview unless told otherwise"
    ['dry_run', 'true'],
    ['dry_run_refresh', 'true'],
    // "do not write unless told to"
    ['apply', 'false'],
    ['force', 'false'],
    ['overwrite', 'false']
  ];
  const problems: string[] = [];
  for (const file of workflowFiles) {
    const text = readFileSync(join(WORKFLOW_DIR, file), 'utf8');
    for (const [name, safe] of SAFE_DEFAULT) {
      // Match the input block: `  name:` then its indented body up to the next
      // key at the same indent.
      const block = new RegExp(`^(\\s+)${name}:\\s*$([\\s\\S]*?)(?=^\\1\\S|^\\S)`, 'm').exec(text);
      if (!block || !/type:\s*boolean/.test(block[2])) {
        continue;
      }
      const declared = /default:\s*(true|false)/.exec(block[2])?.[1];
      if (declared !== undefined && declared !== safe) {
        problems.push(`${file}: input \`${name}\` defaults to ${declared}; the safe default is ${safe}`);
      }
    }
  }
  return problems;
});

check('workflows declare explicit permissions', () => {
  // A workflow with no `permissions:` block inherits the repository default,
  // which may be read-write on every scope. Least privilege has to be written down.
  return workflowFiles
    .filter(file => !/^\s*permissions:/m.test(readFileSync(join(WORKFLOW_DIR, file), 'utf8')))
    .map(file => `${file} declares no permissions block (inherits repository default)`);
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

if (!QUIET) {
  for (const name of passes) {
    console.log(`  ok   ${name}`);
  }
}
for (const failure of failures) {
  console.error(`  FAIL ${failure}`);
}

if (failures.length) {
  console.error(
    `\ncheck-repo-metadata: ${failures.length} problem(s) across ${passes.length + failures.length} checks`
  );
  process.exit(1);
}
if (!QUIET) {
  console.log(`\ncheck-repo-metadata: ${passes.length} checks passed`);
}
