import assert from 'node:assert/strict';
import test from 'node:test';
import { latestMajor } from '../../src/pages/home/latestMajor.ts';

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('home features the biggest major of the latest weekend, by the count its own file carries', async t => {
  const small = `${daysAgo(3)}, Regional Championship Brisbane`;
  const big = `${daysAgo(3)}, Regional Championship Frankfurt`;
  const older = `${daysAgo(10)}, Regional Championship Lille`;
  const players: Record<string, number> = { [small]: 817, [big]: 2793, [older]: 5000 };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const key = Object.keys(players).find(k => decodeURIComponent(String(input)).includes(k));
    return Response.json({ name: key, playerCount: players[key ?? ''] });
  });
  assert.equal(await latestMajor([small, big, older]), big);
});
