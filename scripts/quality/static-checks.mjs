const windows = process.platform === 'win32';
const npm = windows ? 'npm.cmd' : 'npm';
const npx = windows ? 'npx.cmd' : 'npx';

const scripts = [
  'format:check',
  'typecheck',
  'typecheck:backend',
  'typecheck:node',
  'typecheck:domain',
  'check:design',
  'knip',
  'knip:production',
  'check:architecture',
  'lint:python',
  'lint:workflows',
  'check:metadata',
  'check:generated'
];

// typescript-eslint builds the program of each tsconfig in parserOptions.project,
// in order, until one holds the file. One ESLint process per owning tsconfig
// keeps the frontend and backend processes from building the programs after
// theirs; the node group also takes root files and anything else.
const groups = [
  { name: 'frontend', roots: ['src', 'shared'] },
  { name: 'backend', roots: ['functions'] },
  { name: 'node', roots: ['scripts', 'tests', '.github/scripts'] }
];
const everything = [...groups.flatMap(group => group.roots), '*.config.mjs', '*.config.ts', '.dependency-cruiser.cjs'];
const eslintOptions = [
  '--ext',
  '.ts,.tsx,.mts,.mjs,.js',
  '--max-warnings',
  '0',
  '--report-unused-disable-directives',
  '--no-warn-ignored'
];

const owner = target =>
  groups.find(group => group.roots.some(root => target === root || target.startsWith(`${root}/`))) ?? groups.at(-1);

/**
 * ESLint as one step per group that has targets. `lint` is 'all' or a list of
 * files; a group's process lints only its own targets.
 */
export function lintSteps(lint) {
  const targets = lint === 'all' ? everything : lint;
  return groups
    .map(group => ({ group, files: targets.filter(target => owner(target) === group) }))
    .filter(({ files }) => files.length > 0)
    .map(({ group, files }) => ({
      label: `lint ${group.name}`,
      commands: [[npx, ['eslint', ...eslintOptions, ...files]]]
    }));
}

/** The static checks as steps for runSteps: the package scripts, then ESLint for `lint`. */
export function staticSteps(lint = 'all') {
  const steps = scripts.map(script => ({ label: script, commands: [[npm, ['run', script]]] }));
  return [...steps, ...lintSteps(lint)];
}
