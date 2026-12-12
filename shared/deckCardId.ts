/**
 * Shared deck-card identity helpers.
 *
 * `buildCardId` builds the `SET~NUMBER`
 * key the filter aggregator uses. `canonicalizeDeckCard` rewrites a deck card to
 * its canonical printing so a cardId built from a canonicalized report item (the
 * data layer canonicalizes reports at read time) matches the deck-side card.
 *
 * Both were originally local to AdvancedPanel; lifted here so the card-impact
 * analyzer counts cards exactly the same way.
 */
import { buildCardId, cardUid, getCanonicalCardFromData, parseCardUid } from './data/cardIdentity';

interface DeckCard {
  name?: string;
  set?: string;
  number?: string | number;
  count?: number;
}

export { buildCardId };

/**
 * Rewrite a deck card's (name, set, number) to the canonical printing. Without
 * this, a rule built from e.g. Dragapult ex PRE/073 would match zero decks that
 * list the card under TWM/130.
 *
 * The synonym DB keys numbers in zero-padded form (e.g. JTG::098) but deck cards
 * carry the raw integer (e.g. JTG/98), so normalize before the lookup.
 */
function canonicalizeDeckCard(card: DeckCard, db: Parameters<typeof getCanonicalCardFromData>[0]): DeckCard {
  if (!card?.name || !card?.set || card.number === undefined || card.number === null) {
    return card;
  }
  const variantUid = cardUid(card.name, card.set, card.number);
  if (!variantUid) {
    return card;
  }
  const canonical = getCanonicalCardFromData(db, variantUid);
  if (canonical === variantUid) {
    return card;
  }
  const parsed = parseCardUid(canonical);
  if (!parsed) {
    return card;
  }
  return { ...card, ...parsed };
}

/**
 * Build the `SET~NUMBER` match key for a report card, resolved to its GLOBAL
 * canonical printing. Report items on a rebaked ("rolling canonical") event
 * carry a period-correct variant print, but the decks the filter/lens match
 * against are canonicalized to the global print — so the match key must be
 * globalized on both sides. Returns null when set/number are absent.
 */
export function buildCanonicalCardId(
  card: { name?: string; set?: string | null; number?: string | number | null },
  db: Parameters<typeof getCanonicalCardFromData>[0]
): string | null {
  if (!card.set || card.number === undefined || card.number === null) {
    return null;
  }
  const canonical = db
    ? canonicalizeDeckCard({ name: card.name ?? '', set: card.set, number: card.number, count: 0 }, db)
    : card;
  return canonical.set ? buildCardId(canonical.set, canonical.number ?? null) : null;
}
