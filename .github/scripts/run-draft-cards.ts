#!/usr/bin/env node
/**
 * Builds Draft's card book for each upcoming major from what is known when its
 * picks open (see lib/draftCards.ts).
 *
 * Reads:   reports/Trends - Last 30 Days/history.json, the production release's
 *          majors, the online report's cards for decks too new for majors,
 *          live/v1/schedule.json
 * Writes:  live/v1/{slug}/draft-cards.json and draft-players.json for every
 *          scheduled event whose picks open within the next few days. Picks
 *          open at midnight at the venue on the day before round 1
 *          (shared/live/draftDay), or sooner once the event's roster features
 *          players (functions/lib/draft/house); a build that would land after that writes
 *          nothing, so each book is final before its picks open. The book
 *          carries a revision that every card pick names. And
 *          live/v1/draft/lists/{rk9Id}.json for every major in the production
 *          release from the last few weeks (lib/draftResults).
 *
 * With --event, --picks-open and --out it builds one book into a file instead,
 * reading the public bucket when no R2 credentials are set:
 *   npx tsx .github/scripts/run-draft-cards.ts --event 2026-11-20 --picks-open 2026-11-20 \
 *     --decks "Dragapult,N's Zoroark" --out book.json
 */

import { writeFile } from 'node:fs/promises';
import process from 'node:process';
import { parseArgs } from 'node:util';
import {
  draftCardsKey,
  draftFeaturedKey,
  draftListsKey,
  draftPlayersKey,
  LISTS_DAYS,
  readFeatured
} from '../../shared/draft/files';
import { draftNoticeDay, opensAt } from '../../shared/live/draftDay';
import { LIVE_SCHEDULE_KEY } from '../../shared/live/schedule';
import { LIVE_CACHE_CONTROL } from '../../shared/live/tick';
import type { LiveEvent, LiveSchedule } from '../../shared/live/types';
import catalog from './data/set-catalog.json';
import { type JsonReader, loadProductionRelease } from './lib/build/productionRelease';
import { bookDue, buildDraftBook, withRevision } from './lib/draftCards';
import { draftPlayers, eventOutcomes, type ReleaseMeta } from './lib/draftResults';
import { optionalEnv, r2Config } from './lib/env';
import { createR2Client, putJsonIfChanged, readJson } from './lib/r2.mjs';

const PUBLIC_BUCKET = 'https://r2.ciphermaniac.com';

function publicReader(): JsonReader {
  return {
    async read<T>(key: string): Promise<T | null> {
      const response = await fetch(`${PUBLIC_BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`);
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`${key}: HTTP ${response.status}`);
      }
      return (await response.json()) as T;
    }
  };
}

function bucket() {
  const config = r2Config();
  const client = createR2Client(config);
  const reader: JsonReader = { read: key => readJson(client, config.bucket, key) };
  return { config, client, reader };
}

async function buildOne(values: Record<string, string | undefined>): Promise<void> {
  const reader = optionalEnv('R2_ACCESS_KEY_ID', '') ? bucket().reader : publicReader();
  const book = await buildDraftBook(reader, {
    eventDate: values.event ?? '',
    picksOpen: values['picks-open'] ?? '',
    decks: values.decks?.split(','),
    sets: catalog.sets
  });
  await writeFile(values.out ?? '', `${JSON.stringify(book)}\n`);
  console.log(`[draft-cards] ${book.cards.length} cards, ${book.decks.length} decks -> ${values.out}`);
}

/** Whether the event's book is still rebuilt: picks open the day before round 1, or once its roster features players. */
async function stillDue(reader: JsonReader, event: LiveEvent): Promise<boolean> {
  return (
    bookDue(opensAt(event), Date.now()) &&
    !readFeatured(await reader.read<unknown>(draftFeaturedKey(event.slug)))?.players.length
  );
}

async function buildScheduled(): Promise<void> {
  const { config, client, reader } = bucket();
  const put = (key: string, value: unknown) =>
    putJsonIfChanged(client, config.bucket, key, { value, cacheControl: LIVE_CACHE_CONTROL });
  const schedule = await reader.read<LiveSchedule>(LIVE_SCHEDULE_KEY);
  const today = new Date().toISOString().slice(0, 10);
  const due: LiveEvent[] = [];
  for (const entry of schedule?.events ?? []) {
    if (await stillDue(reader, entry)) {
      due.push(entry);
    }
  }
  const players = due.length > 0 ? await draftPlayers(reader) : null;
  for (const event of due) {
    const book = await buildDraftBook(reader, {
      eventDate: event.lastDay,
      picksOpen: draftNoticeDay(event),
      sets: catalog.sets
    });
    // Checked again at the write, so a slow run never changes a book once its picks are open.
    if (!(await stillDue(reader, event))) {
      console.log(`[draft-cards] ${event.slug}: picks opened during the build, book left as it was`);
      continue;
    }
    await put(draftCardsKey(event.slug), withRevision(book));
    await put(draftPlayersKey(event.slug), players);
    console.log(`[draft-cards] ${event.slug}: ${book.cards.length} cards`);
  }
  await buildLists(reader, put, today);
}

/** The lists' outcomes for each recent major in the release, by its RK9 ID; past LISTS_DAYS, Draft takes them as final. */
async function buildLists(reader: JsonReader, put: (key: string, value: unknown) => Promise<unknown>, today: string) {
  const since = new Date(Date.parse(today) - LISTS_DAYS * 86_400_000).toISOString().slice(0, 10);
  const release = await loadProductionRelease(reader);
  for (const [folder, root] of Object.entries(release.events).filter(([name]) => name.slice(0, 10) >= since)) {
    const meta = await reader.read<ReleaseMeta>(`${root.replace(/^\/+/, '')}/meta.json`);
    const outcomes = meta?.rk9Id ? await eventOutcomes(reader, root, meta) : null;
    if (meta?.rk9Id && outcomes) {
      await put(draftListsKey(meta.rk9Id), outcomes);
      console.log(`[draft-cards] ${folder}: lists for ${meta.rk9Id}`);
    }
  }
}

const { values } = parseArgs({
  options: {
    event: { type: 'string' },
    'picks-open': { type: 'string' },
    decks: { type: 'string' },
    out: { type: 'string' }
  }
});

(values.event ? buildOne(values) : buildScheduled()).catch((error: unknown) => {
  console.error('[draft-cards] Failed:', error);
  process.exitCode = 1;
});
