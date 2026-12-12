/**
 * tests/data/card-report-parity.test.ts
 *
 * Parity pins for the card-report builder in `shared/data/reports/cardReport.ts`.
 *
 * The fixture hashes below were taken from the retired pre-move `reportBuilder.ts`
 * (found-only sort, ties in first-seen deck order) when it was dropped from this
 * file: every row except `rank` must stay identical to what it produced. The one
 * approved difference is the tie-breaker: equal-`found` items are
 * name- then-uid ordered, so the output no longer depends on input order.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

import { generateReportFromDecks } from '../../shared/data/reports/cardReport.js';
import type { CardEntry, DeckEntry, ReportItem } from '../../shared/data/reports/cardReport';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, '..', 'fixtures', 'data-pipeline');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strip volatile `rank` and sort items by uid/name so content can be compared
 *  independent of ordering. */
function contentKey(items: ReportItem[]): Array<Omit<ReportItem, 'rank'>> {
  return items.map(({ rank: _rank, ...rest }) => rest).sort((a, b) => (a.uid || a.name).localeCompare(b.uid || b.name));
}

/** Assert items obey the total order: pct desc, found desc, name asc, uid asc. */
function assertTotalOrder(items: ReportItem[]): void {
  for (let i = 1; i < items.length; i += 1) {
    const prev = items[i - 1];
    const cur = items[i];
    if (prev.pct !== cur.pct) {
      assert.ok(prev.pct > cur.pct, `pct must be non-increasing at index ${i}`);
      continue;
    }
    if (prev.found !== cur.found) {
      assert.ok(prev.found > cur.found, `found must be non-increasing within equal pct at ${i}`);
      continue;
    }
    const nameCmp = prev.name.localeCompare(cur.name);
    if (nameCmp !== 0) {
      assert.ok(nameCmp < 0, `name must be ascending within equal found at ${i}`);
      continue;
    }
    assert.ok((prev.uid || '').localeCompare(cur.uid || '') <= 0, `uid must be ascending within equal name at ${i}`);
  }
  // Ranks are dense and 1-based.
  items.forEach((item, index) => assert.strictEqual(item.rank, index + 1));
}

/** Adapt a normalized-fixture deck to the card-report input shape. */
interface FixtureCard {
  canonical?: { name?: string; set?: string | null; number?: string | null };
  count?: number;
  category?: string;
  trainerType?: string;
  energyType?: string;
  aceSpec?: boolean;
  regulationMark?: string;
}
function toDeck(deck: { cards?: FixtureCard[] }): DeckEntry {
  const cards: CardEntry[] = (deck.cards || []).map(card => ({
    name: card.canonical?.name,
    set: card.canonical?.set ?? undefined,
    number: card.canonical?.number ?? undefined,
    count: card.count,
    category: card.category,
    trainerType: card.trainerType,
    energyType: card.energyType,
    aceSpec: card.aceSpec,
    regulationMark: card.regulationMark
  }));
  return { cards };
}

function loadFixtureDecks(name: string): DeckEntry[] {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as { decks?: Array<{ cards?: FixtureCard[] }> };
  return (raw.decks || []).map(toDeck);
}

// ---------------------------------------------------------------------------
// Fixture parity: content matches the retired builder; ordering is total.
// ---------------------------------------------------------------------------
const RETIRED_CONTENT: Record<string, { deckTotal: number; sha256: string }> = {
  'labs-event.json': { deckTotal: 4, sha256: '3da495893c6889b5d1d717c24f5e9b79c796d69dec1a0e9948937d3c10759c93' },
  'online-window.json': { deckTotal: 3, sha256: 'ed443615bc127205593f08fbfe9f1c690aa36709df69607bf258a5d42288868c' }
};

test('fixtures: content matches the retired builder and is totally ordered', () => {
  for (const [fixture, pinned] of Object.entries(RETIRED_CONTENT)) {
    const decks = loadFixtureDecks(fixture);
    const report = generateReportFromDecks(decks, decks.length, null);

    assert.strictEqual(report.deckTotal, pinned.deckTotal, fixture);
    const content = createHash('sha256')
      .update(JSON.stringify(contentKey(report.items)))
      .digest('hex');
    assert.strictEqual(content, pinned.sha256, fixture);
    assertTotalOrder(report.items);
  }
});

// ---------------------------------------------------------------------------
// Hand-built decks: content parity, and NEW reorders equal-found ties by name.
// ---------------------------------------------------------------------------
function card(name: string, count: number, set?: string, number?: string, category?: string): CardEntry {
  const entry: CardEntry = { name, count };
  if (set !== undefined) {
    entry.set = set;
  }
  if (number !== undefined) {
    entry.number = number;
  }
  if (category !== undefined) {
    entry.category = category;
  }
  return entry;
}

test('hand decks: equal-found ties order by name, not first-seen deck', () => {
  // Zzz and Aaa each appear in exactly 2 of 4 decks -> equal found (2), equal
  // pct (50). Zzz is seen first; the retired found-only sort kept it ahead.
  const decks: DeckEntry[] = [
    { cards: [card('Zzz', 1), card('Mmm', 1)] },
    { cards: [card('Zzz', 2), card('Aaa', 1)] },
    { cards: [card('Aaa', 2), card('Mmm', 1)] },
    { cards: [card('Mmm', 1)] }
  ];

  const report = generateReportFromDecks(decks, decks.length, null);
  assertTotalOrder(report.items);
  // Mmm is found in 3 decks -> first; the Zzz/Aaa tie goes by name.
  const split = [
    { copies: 1, players: 1, percent: 50 },
    { copies: 2, players: 1, percent: 50 }
  ];
  assert.deepStrictEqual(report.items, [
    { rank: 1, name: 'Mmm', found: 3, total: 4, pct: 75, dist: [{ copies: 1, players: 3, percent: 100 }] },
    { rank: 2, name: 'Aaa', found: 2, total: 4, pct: 50, dist: split },
    { rank: 3, name: 'Zzz', found: 2, total: 4, pct: 50, dist: split }
  ]);
});

test('ordering is permutation-invariant across many deck orderings', () => {
  const base: DeckEntry[] = [
    { cards: [card('Iono', 3, 'PAL', '185', 'trainer'), card('Pikachu', 2, 'SVI', '1', 'pokemon')] },
    { cards: [card('Pikachu', 2, 'SVI', '001', 'pokemon'), card('Boss', 1, 'MEG', '114', 'trainer')] },
    { cards: [card('Iono', 4, 'PAL', '185', 'trainer'), card('Charizard', 1, 'SWSH', '12', 'pokemon')] },
    { cards: [card('Boss', 1, 'MEG', '114', 'trainer'), card('Pikachu', 1, 'SVI', '1', 'pokemon')] }
  ];

  const reference = generateReportFromDecks(base, base.length, null);
  assertTotalOrder(reference.items);

  // Every rotation of the deck order must yield byte-identical output.
  for (let shift = 1; shift < base.length; shift += 1) {
    const rotated = [...base.slice(shift), ...base.slice(0, shift)];
    const report = generateReportFromDecks(rotated, rotated.length, null);
    assert.deepStrictEqual(report.items, reference.items, `rotation by ${shift} must match reference`);
  }
});
