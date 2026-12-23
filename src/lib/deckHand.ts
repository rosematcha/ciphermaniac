import { normalizeCardNumber } from '../../shared/data/cardIdentity/identifiers';
import { HAND, PRIZES } from '../../shared/decklist/odds';

export interface DeckBodyCard {
  name: string;
  count: number;
  set?: string;
  number?: string;
  category?: string;
}

/** Evolved Pokémon the evolution data leaves blank: revived fossils, and names it has never seen. */
const UNLISTED = new Set(
  (
    'Aerodactyl,Amaura,Anorith,Archen,Arctovish,Arctozolt,Cranidos,Dracovish,Dracozolt,Kabuto,Lileep,Omanyte,' +
    'Shieldon,Tirtouga,Tyrunt,Mega Lucario Z ex,Persian,Porygon2,Pupitar'
  ).split(',')
);
/** Never Basic, for a printing the evolution data lacks. */
const EVOLVED = / (VMAX|VSTAR|V-UNION|LEGEND|LV\.X|BREAK)$/;
/** Cards that aren't Basic Pokémon but may be put down when setting up. */
const STARTS_ANYWAY = new Set(['CRZ::044', 'MEG::028', 'PAR::175', 'STS::096']);

export interface CardFacts {
  /** `SET::NUMBER` of every printing known to evolve, and from what. */
  evolvesFrom: ReadonlyMap<string, string>;
  /** Each name's usual printing, `Name::SET::NUMBER`. */
  canonicals: Readonly<Record<string, string>>;
}

/** Whether a hand holding this card can be kept: a Basic Pokémon, or a card that says it can start. */
export function canStart(card: DeckBodyCard, { evolvesFrom, canonicals }: CardFacts): boolean {
  const key = `${card.set}::${normalizeCardNumber(card.number)}`;
  return (
    STARTS_ANYWAY.has(key) ||
    (card.category?.split('/')[0] === 'pokemon' &&
      !evolvesFrom.has(key) &&
      // A printing the data lacks goes by the name's usual one.
      !evolvesFrom.has(canonicals[card.name]?.slice(card.name.length + 2) ?? '') &&
      !UNLISTED.has(card.name) &&
      !EVOLVED.test(card.name))
  );
}

/** The list's cards one by one, shuffled. */
function shuffled<T extends DeckBodyCard>(cards: readonly T[]): T[] {
  const deck = cards.flatMap(card => Array.from({ length: card.count }, () => ({ ...card })));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

/** Seven cards and six prizes, dealt again until the seven can start, and how many deals that threw back. */
export function openingHand<T extends DeckBodyCard>(cards: readonly T[], starts: (card: T) => boolean) {
  let deck = shuffled(cards);
  let mulligans = 0;
  while (deck.some(starts) && !deck.slice(0, HAND).some(starts)) {
    deck = shuffled(cards);
    mulligans += 1;
  }
  return { hand: deck.slice(0, HAND), prizes: deck.slice(HAND, HAND + PRIZES), mulligans };
}
