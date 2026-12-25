import { canonicalizeArchetypeLabel, normalizeForLookup } from '../data/archetypes/identity';

const GENERIC_ARCHETYPE_NAMES = new Set([
  '',
  'other',
  'other deck',
  'other decks',
  'rogue',
  'unknown',
  'unclassified',
  'uncategorized',
  'none',
  'n a',
  'na'
]);

export function isGenericArchetypeName(value: unknown): boolean {
  const normalized = normalizeForLookup(value);
  return !normalized || GENERIC_ARCHETYPE_NAMES.has(normalized);
}

/** The deck name Limitless gave, or Unknown. The source says whether it names a real archetype. */
export function resolveArchetypeClassification(deck?: { name?: string | null; id?: string | null }) {
  const name = canonicalizeArchetypeLabel(deck?.name);
  const named = isGenericArchetypeName(name) ? 'fallback' : 'api-name';
  return { name: name || 'Unknown', id: deck?.id || null, source: name ? named : 'unknown' } as const;
}
