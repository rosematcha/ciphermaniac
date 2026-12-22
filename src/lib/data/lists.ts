/**
 * The compact list index (`lists.json`) and its decoding.
 *
 * The producer stores every repeated string once (see
 * shared/data/reports/listIndex); this module turns the positional rows back
 * into records a page can render, resolving each card once through the synonym
 * database so a card page finds its lists whichever printing the player
 * registered.
 * @module src/lib/data/lists
 */

import { dataClient } from './client';
import { tournamentPath } from './paths';
import { cardUid, getCanonicalCardFromData, type SynonymDatabase } from '../../../shared/data/cardIdentity.js';
import type { ListIndexPayload } from '../../../shared/data/reports/listIndex';

const { fetchJsonOptional } = dataClient;

/**
 * Whether an event id is Limitless Play's. A Play-sourced format can also
 * carry events from limitlesstcg.com (EFG's Regionals), which have no Play page.
 */
export function isPlayEventId(id: string): boolean {
  return /^[0-9a-f]{24}$/.test(id);
}

export function fetchListIndex(tournament: string): Promise<ListIndexPayload | null> {
  return fetchJsonOptional<ListIndexPayload>(`${tournamentPath(tournament)}/lists.json`);
}

export interface ListCard {
  name: string;
  set: string;
  number: string;
  category: string;
  count: number;
  /** Global-canonical UID, '' for a bare-name card. */
  uid: string;
}

/** One published list, decoded from the index. */
export interface ListRecord {
  /** Position in the index; stable for the payload's lifetime. */
  id: number;
  player: string;
  country: string;
  /** 0 when unknown. */
  placement: number;
  /** Archetype label as the producer stored it (join via normalizeArchetypeName). */
  archetype: string;
  event: { id: string; name: string; date: string; players: number } | null;
  tags: ReadonlySet<string>;
  cards: ListCard[];
  /** False when decoding without a populated synonym database. Raw UIDs remain available for lookup. */
  canonicalIdentityAvailable?: boolean;
  /** Global-canonical UID of every card in the list. */
  uids: ReadonlySet<string>;
}

/** Card dictionary entry -> global canonical UID ('' for bare-name cards). */
function canonicalUids(payload: ListIndexPayload, db: SynonymDatabase | null): string[] {
  return payload.cards.map(([name, set, number]) => {
    const uid = set && number ? cardUid(name, set, number) : null;
    return uid ? getCanonicalCardFromData(db, uid) : '';
  });
}

interface DecodeContext {
  payload: ListIndexPayload;
  uids: string[];
  events: Array<ListRecord['event']>;
  canonicalIdentityAvailable: boolean;
}

function decodeRow(context: DecodeContext, row: ListIndexPayload['decks'][number], id: number): ListRecord {
  const { payload, uids, events, canonicalIdentityAvailable } = context;
  const [player, country, placement, archetype, event, tagBits, pairs] = row;
  const cards: ListCard[] = [];
  const listUids = new Set<string>();
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const entry = payload.cards[pairs[i]];
    if (!entry) {
      continue;
    }
    const [name, set, number, category] = entry;
    const uid = uids[pairs[i]] ?? '';
    cards.push({ name, set, number, category, count: pairs[i + 1], uid });
    if (uid) {
      listUids.add(uid);
    }
  }
  return {
    id,
    player,
    country,
    placement,
    archetype: payload.archetypes[archetype] ?? '',
    event: events[event] ?? null,
    tags: new Set(payload.tags.filter((_, bit) => tagBits & (1 << bit))),
    cards,
    canonicalIdentityAvailable,
    uids: listUids
  };
}

/**
 * Decode the index's rows, every one or only those whose archetype label `keep` accepts. A row
 * keeps its position in the index as its `id` either way, so filtering never renumbers a list.
 * Filtering before decoding matters: the online index holds over 6,000 lists and a page wants one
 * archetype's few hundred.
 */
export function decodeListIndex(
  payload: ListIndexPayload & { ids?: readonly number[] },
  db: SynonymDatabase | null,
  keep: (archetype: string) => boolean = () => true
): ListRecord[] {
  const context: DecodeContext = {
    payload,
    uids: canonicalUids(payload, db),
    events: payload.events.map(([id, name, date, players]) => ({ id, name, date, players })),
    canonicalIdentityAvailable: Boolean(db && Object.keys(db.synonyms).length > 0)
  };
  const kept = payload.archetypes.map(label => keep(label ?? ''));
  const records: ListRecord[] = [];
  payload.decks.forEach((row, id) => {
    if (kept[row[3]] ?? keep('')) {
      records.push(decodeRow(context, row, payload.ids?.[id] ?? id));
    }
  });
  return records;
}
