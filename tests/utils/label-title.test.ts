import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { balanceTitle, titleLinesFor } from '../../src/lib/labelmaker/renderLabel';
import { defaultConfig } from '../../src/lib/labelmaker/types';

const withTitle = (title: string, extra: Partial<typeof defaultConfig> = {}) => ({
  ...defaultConfig,
  ...extra,
  title
});

test('titles break at manual /n or \\n markers, else at the duo auto-break', () => {
  const cases = [
    ['a title without a manual break stays on one line', withTitle('Team Rocket Honchkrow'), ['Team Rocket Honchkrow']],
    ['/n breaks the title where it was typed', withTitle("Team Rocket's /n Honchkrow"), ["Team Rocket's", 'Honchkrow']],
    ['a backslash-n break works too', withTitle("Team Rocket's \\n Honchkrow"), ["Team Rocket's", 'Honchkrow']],
    ['more than one manual break is honoured', withTitle('a /n b /n c'), ['a', 'b', 'c']],
    [
      'a manual break overrides the duo auto-break',
      withTitle('Team Rocket /n Honchkrow', { pokemon2: 'honchkrow', titleBreak: true }),
      ['Team Rocket', 'Honchkrow']
    ],
    [
      'the duo auto-break still splits at the first space',
      withTitle('Team Rocket Honchkrow', { pokemon2: 'honchkrow', titleBreak: true }),
      ['Team', 'Rocket Honchkrow']
    ]
  ] as const;
  for (const [name, config, expected] of cases) {
    assert.deepEqual(titleLinesFor(config), expected, name);
  }
});

test('a title too wide for one line breaks evenly, never inside a name or before a lone suffix', () => {
  // One unit per character; the column fits 12.
  const balance = (title: string, names: string[]) => balanceTitle([title], line => line.length, 12, names);
  assert.deepEqual(balance('Gardevoir ex', ['gardevoir']), ['Gardevoir ex'], 'a title that fits stays on one line');
  assert.deepEqual(
    balance('Lost Zone Giratina', ['giratina-origin']),
    ['Lost Zone', 'Giratina'],
    'the most even break wins'
  );
  assert.deepEqual(
    balance('Entei Iron Valiant', ['entei', 'iron-valiant']),
    ['Entei', 'Iron Valiant'],
    'a name stays whole'
  );
  assert.deepEqual(
    balance('Roaring Moon ex', ['roaring-moon']),
    ['Roaring Moon ex'],
    'no allowed break leaves it to shrink'
  );
  assert.deepEqual(
    balance('Raging Bolt ex Ogerpon ex', ['raging-bolt', 'ogerpon']),
    ['Raging Bolt ex', 'Ogerpon ex'],
    'a suffix mid-title stays with its Pokemon'
  );
  assert.deepEqual(
    balance('Gardevoir ex  Zacian V', ['gardevoir', 'zacian']),
    ['Gardevoir ex', 'Zacian V'],
    'runs of spaces still split words'
  );
});
