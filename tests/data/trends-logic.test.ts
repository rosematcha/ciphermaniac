import { describe, it } from 'node:test';
import assert from 'node:assert';
import { buildTrendReport } from '../../shared/onlineMeta/index.ts';

const tournament = (id: string, date: string, deckTotal: number) => ({
  id,
  name: `Tournament ${id}`,
  date,
  players: deckTotal,
  deckTotal,
  format: 'STANDARD'
});

const deck = (
  tournamentId: string,
  archetype: string,
  cards: Array<{ name: string; set?: string; number?: string }> = []
) => ({
  tournamentId,
  archetype,
  successTags: [],
  cards: cards.map(card => ({ count: 1, ...card }))
});

describe('Trends Logic', () => {
  describe('buildTrendReport', () => {
    it('should include small tournaments', () => {
      const tournaments = [
        tournament('t1', '2023-01-01', 20),
        tournament('t2', '2023-01-02', 8), // Small
        tournament('t3', '2023-01-03', 30)
      ];

      const decks = [deck('t1', 'Deck A'), deck('t2', 'Deck A'), deck('t3', 'Deck A')];

      const report = buildTrendReport(decks, tournaments, { minAppearances: 1 });

      // All tournaments count: archetype shares represent what was actually played
      assert.strictEqual(report.tournamentCount, 3);

      // Deck A appears in all 3 tournaments
      const series = report.series.find(ser => ser.displayName === 'Deck A');
      assert.ok(series, 'Deck A series should exist');
      assert.strictEqual(series.appearances, 3);
    });

    it('should backfill missing tournaments with 0 share', () => {
      const tournaments = [tournament('t1', '2023-01-01', 20), tournament('t2', '2023-01-02', 20)];

      // Deck A is only in t1
      const decks = [deck('t1', 'Deck A')];

      const report = buildTrendReport(decks, tournaments, { minAppearances: 1 });
      const series = report.series.find(ser => ser.displayName === 'Deck A');
      assert.ok(series, 'Deck A series should exist');

      // Timeline is aggregated by day; should have entries for both dates
      assert.strictEqual(series.timeline.length, 2);

      const t1Entry = series.timeline.find(entry => entry.date === '2023-01-01');
      const t2Entry = series.timeline.find(entry => entry.date === '2023-01-02');
      assert.ok(t1Entry, 'day 1 entry should exist');
      assert.ok(t2Entry, 'day 2 entry should exist');

      assert.ok(t1Entry.share > 0, 'T1 should have share > 0');
      assert.strictEqual(t2Entry.share, 0, 'T2 should have share 0');
      assert.strictEqual(t2Entry.decks, 0, 'T2 should have 0 decks');
    });
  });
});

describe('buildTrendReport signal guards', () => {
  it('drops days under the deck floor from every timeline', () => {
    const tournaments = [
      tournament('big', '2026-08-20T18:00:00Z', 2),
      tournament('tiny', '2026-08-21T18:00:00Z', 1),
      tournament('big2', '2026-08-22T18:00:00Z', 2)
    ];
    const decks = [
      deck('big', 'Deck A'),
      deck('big', 'Deck B'),
      deck('tiny', 'Deck A'),
      deck('big2', 'Deck A'),
      deck('big2', 'Deck B')
    ];

    const report = buildTrendReport(decks, tournaments, { minAppearances: 1, minDayDecks: 2 });
    for (const series of report.series) {
      assert.deepStrictEqual(
        series.timeline.map(point => point.date),
        ['2026-08-20', '2026-08-22'],
        `${series.displayName} should skip the one-deck day`
      );
    }
    // The floor removes days from the chart, not decks from the totals.
    assert.strictEqual(report.deckTotal, 5);
  });

  it('leaves the Other bucket out of the series', () => {
    const tournaments = [tournament('t1', '2026-08-20T18:00:00Z', 3)];
    const decks = [deck('t1', 'Deck A'), deck('t1', 'Other'), deck('t1', 'Unknown')];

    const report = buildTrendReport(decks, tournaments, { minAppearances: 1 });
    assert.deepStrictEqual(
      report.series.map(series => series.displayName),
      ['Deck A']
    );
    // Bucket decks still sit in the denominator: Deck A is 1 of 3.
    assert.strictEqual(report.series[0].timeline[0].share, 33.33);
  });
});
