/**
 * tests/pages/home-event-stories.test.ts
 * Which deck and card the home page names for an event.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildEventStories } from '../../src/pages/home/eventStories.ts';
import type { LegacyConversionIndex } from '../../shared/data/reports/conversion.ts';
import type { TournamentParticipant } from '../../src/types/index.ts';

let nextId = 0;
function pilots(deck: string, count: number, day2: number, wins = 5, losses = 4): TournamentParticipant[] {
  return Array.from({ length: count }, (_, i) => ({
    tpId: nextId++,
    name: `${deck} ${i}`,
    deckName: deck,
    madePhase2: i < day2,
    wins,
    losses,
    ties: 0
  }));
}

/** A 1,000-player field at a 20% Day 2 rate before the decks under test. */
function field(...decks: TournamentParticipant[][]): TournamentParticipant[] {
  return [...pilots('Filler', 600, 120), ...decks.flat()];
}

test('names the deck furthest above and below the Day 2 rate', () => {
  const players = field(pilots('Crustle', 80, 30), pilots('Rayquaza', 120, 10), pilots('Steady', 200, 40));
  const stories = buildEventStories(players, null, null);
  assert.deepEqual(
    stories.map(s => [s.kind, s.subject, s.made, s.of]),
    [
      ['best', 'Crustle', 30, 80],
      ['worst', 'Rayquaza', 10, 120]
    ]
  );
});

test('falls back to the best win rate when no big deck clearly missed Day 2', () => {
  const players = field(pilots('Crustle', 80, 30, 6, 3), pilots('Winner', 50, 12, 8, 1), pilots('Steady', 200, 38));
  const stories = buildEventStories(players, null, null);
  assert.deepEqual(
    stories.map(s => [s.kind, s.subject]),
    [
      ['best', 'Crustle'],
      ['winRate', 'Winner']
    ]
  );
});

test('leaves the winner deck, Other, and small decks out', () => {
  const players = field(
    pilots('Champion', 100, 60),
    pilots('Other', 100, 60),
    pilots('Tiny', 10, 10),
    pilots('Ok', 60, 30)
  );
  const stories = buildEventStories(players, null, 'Champion');
  assert.equal(stories[0].subject, 'Ok');
});

test('names the card whose lists converted best, from 50 lists up', () => {
  const conversion: LegacyConversionIndex = {
    day1Total: 1000,
    day2Total: 200,
    cards: {
      'Rare Pick::AAA::001': { day1: 20, day2: 15 },
      'Lumiose City::POR::077': { day1: 90, day2: 30 },
      'Staple::BBB::002': { day1: 900, day2: 190 }
    }
  };
  const tech = buildEventStories(field(), conversion, null).find(s => s.kind === 'tech');
  assert.deepEqual(tech?.card, { set: 'POR', number: '077' });
  assert.equal(tech?.subject, 'Lumiose City');
  assert.equal(Math.round(tech?.field ?? 0), 20);
});

test("the win-rate story's field is every player's win rate", () => {
  // Champion wins 9 of 10 and is left out of the stories but not the field.
  const players = [
    ...pilots('Champion', 10, 0, 9, 1),
    ...pilots('Winner', 40, 0, 6, 4),
    ...pilots('Rest', 50, 0, 4, 6)
  ];
  const story = buildEventStories(players, null, 'Champion').find(s => s.kind === 'winRate');
  assert.equal(story?.subject, 'Winner');
  assert.equal(Math.round(story?.field ?? 0), 53);
});
