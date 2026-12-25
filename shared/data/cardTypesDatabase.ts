/**
 * The card types database's shape, and filling a card's type fields from it.
 * @module shared/data/cardTypesDatabase
 */

import { canonicalizeVariant } from './cardIdentity';

interface CardTypeInfo {
  /** Internal parser schema marker used to backfill newly introduced metadata once. */
  metadataVersion?: number;
  cardType?: string;
  subType?: string;
  fullType?: string;
  evolutionInfo?: string;
  /** Structured evolution stage (`basic`, `stage1`, `stage2`, `vstar`, ...). */
  stage?: string;
  regulationMark?: string;
  aceSpec?: boolean;
  abilities?: string[];
  attacks?: string[];
  /* Enrichment fields emitted by scripts/build-card-types.mjs (July 2026+).
     Older database entries predate them, so every field stays optional. */
  hp?: number;
  pokemonType?: string;
  weakness?: string;
  resistance?: string;
  retreatCost?: number;
  rarity?: string;
  artist?: string;
  text?: string;
  abilityDetails?: { name: string; effect: string | null }[];
  attackDetails?: { cost: string | null; name: string; damage: string | null; effect: string | null }[];
  legality?: Record<string, string>;
  lastUpdated?: string;
}

export type CardTypesDatabase = Record<string, CardTypeInfo>;

interface CardRecord {
  name?: string;
  set?: string | null;
  number?: string | number | null;
  count?: number;
  category?: string;
  trainerType?: string;
  energyType?: string;
  aceSpec?: boolean;
  regulationMark?: string;
  evolutionInfo?: string;
  fullType?: string;
}

/** Report fields the database fills when a card doesn't carry them already. */
type FillableField = 'category' | 'trainerType' | 'energyType' | 'evolutionInfo' | 'fullType';

function fillableFields(info: CardTypeInfo): [FillableField, string | undefined][] {
  return [
    ['category', info.cardType],
    ['trainerType', info.cardType === 'trainer' ? info.subType : undefined],
    ['energyType', info.cardType === 'energy' ? info.subType : undefined],
    ['evolutionInfo', info.cardType === 'pokemon' ? info.evolutionInfo : undefined],
    ['fullType', info.fullType]
  ];
}

/**
 * The database key for a card. Keys use an upper-case set and a padded number
 * (`SFA::057`) while Limitless decklists don't pad (`57`), so both are
 * normalized first.
 */
function databaseKey(card: CardRecord | null | undefined): string | null {
  const [set, number] = canonicalizeVariant(card?.set, card?.number);
  return set && number ? `${set}::${number}` : null;
}

export function enrichCardWithType<T extends CardRecord>(card: T, database: CardTypesDatabase): T {
  const key = databaseKey(card);
  if (!key) {
    return card;
  }

  const enriched: T = { ...card };
  const typeInfo = database[key];
  if (!typeInfo) {
    return enriched;
  }

  for (const [field, value] of fillableFields(typeInfo)) {
    if (value && !enriched[field]) {
      (enriched as CardRecord)[field] = value;
    }
  }

  if (typeInfo.regulationMark) {
    enriched.regulationMark = typeInfo.regulationMark;
  }

  // No card-type gate: special-energy ACE SPECs (Legacy Energy, Neo Upper
  // Energy, Enriching Energy) are flagged too.
  if (typeInfo.aceSpec) {
    enriched.aceSpec = true;
  }

  return enriched;
}
