/**
 * Draft's one store: the event, its markets and card book, and the season's
 * wallet, behind one interface whether the season is local or signed in.
 *
 * Both quote from the server's published markets. A signed-in pick goes to
 * the server, which prices it, moves the market and answers with the wallet.
 * A local pick is priced the same way in this browser and moves nothing.
 * Local picks settle here with the same shared code the server settles with,
 * from the published markets and the event's lists.
 *
 * On a weekend with more than one event the board's first event carries the
 * deck and card picks (shared/draft/board), and `scope` gives each
 * event's own players and tables a store of their own.
 * @module src/pages/draft/store
 */

import { type Accessor, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { boardBook } from '../../../shared/draft/board';
import {
  cardRevision,
  type DeckInfo,
  deckList,
  HOUSE_CARD,
  isPlayerMarket,
  type Listed,
  type Market,
  type Pick as MarketPick,
  newWallet,
  NO_LISTS,
  openCardPick,
  openDeckPick,
  type Restake,
  settleWallet,
  type Wallet
} from '../../../shared/draft/book';
import { type CardBook, type CardInfo, cardList } from '../../../shared/draft/cards';
import { type EventState, inCut } from '../../../shared/draft/event';
import type { FeaturedFile } from '../../../shared/draft/files';
import { fieldCurrent, fieldMarkets } from '../../../shared/draft/sync';
import type { LiveEvent, LiveIndex } from '../../../shared/live/types';
import {
  fetchBook,
  fetchField,
  fetchIndex,
  fetchLeaders,
  fetchLists,
  fetchMe,
  fetchMine,
  fetchPublished,
  type Leaders,
  type Me,
  openMarket,
  type Part,
  type Posted,
  postPick,
  type Published
} from './data';
import {
  type CardOrder,
  type CardPlaceResult,
  type DeckOrder,
  type DeckPlaceResult,
  localCard,
  localDeck,
  localHouse,
  localPick,
  localSeason,
  type Order,
  type PlaceResult
} from './local';

export interface Book {
  season: string;
  event: EventState | null;
  upcoming: LiveEvent | null;
  markets: Market[];
  /** Every event on the board, its first first; one off a board. */
  parts: Part[];
  /** The board's followed events, its first first, any of which closes its deck and card picks. */
  events: EventState[];
  decks: DeckInfo[];
  cards: CardInfo[];
  /** The card book's revision, which a signed-in deck or card pick names. */
  revision: string;
  wallet: Wallet;
}

/**
 * Looks at the live index (a minute apart while the page is visible) a board
 * goes without reading the season while the index holds still: for what the
 * index doesn't show, other players' picks, the lists, a featured table's result.
 */
const QUIET_LOOKS = 10;
/** How often a visible page looks at the live index. */
const LOOK_MS = 60_000;
/** How often the clock behind the time-based closes ticks. */
const TICK_MS = 15_000;
/** Who is signed in is asked again after a failure, waiting twice as long each time up to a minute. */
const RETRY_MS = 1000;
const RETRY_MOST_MS = 60_000;

/** Every event a wallet has open picks on, for settling. */
function openSlugs(wallet: Wallet): string[] {
  const open = [...wallet.picks, ...wallet.deckPicks, ...wallet.cardPicks, ...wallet.house].filter(p => !p.result);
  return [...new Set(open.map(p => p.slug))];
}

const partsOf = (published: Published | null): Part[] => (published ? [published, ...published.more] : []);

/** Where an event is, as its live index has it and as the server's step copies it (sync `nextState`). */
const whereLive = (index: LiveIndex) =>
  `${index.round}.${Number(index.complete === true)}.${Number(index.finished === true)}`;
const whereServed = (event: EventState) => `${event.round}.${Number(event.complete)}.${Number(event.finished)}`;

/**
 * The board's live indexes, read through the CDN: whether one has moved past
 * what the server last answered, and the version a read should name (`v`) so
 * the server's shared cache can't answer from before it.
 */
export async function lookLive(published: Published | null): Promise<{ behind: boolean; version: string }> {
  const events = partsOf(published).flatMap(p => (p.event ? [p.event] : []));
  const indexes = await Promise.all(events.map(e => fetchIndex(e.slug).catch(() => null)));
  return {
    behind: indexes.some((index, i) => index !== null && whereLive(index) !== whereServed(events[i])),
    version: indexes.map(index => (index ? whereLive(index) : '')).join()
  };
}

/**
 * The new board, keeping any market this page holds at a newer version, or
 * picked and not in the read: a pick's answer can be newer than a shared
 * read. One nobody has picked yet is left to the field to quote again.
 */
function newer(current: Published | null, next: Published): Published {
  const held = new Map(partsOf(current).map(p => [p.event?.slug, new Map(p.markets.map(m => [m.id, m]))]));
  const keep = (part: Part): Part => {
    const mine = held.get(part.event?.slug) ?? new Map<string, Market>();
    const ids = new Set(part.markets.map(m => m.id));
    const kept = part.markets.map(m => {
      const own = mine.get(m.id);
      return own && own.version > m.version ? own : m;
    });
    return { ...part, markets: [...kept, ...[...mine.values()].filter(m => m.version > 0 && !ids.has(m.id))] };
  };
  return { ...next, ...keep(next), more: next.more.map(keep) };
}

/** Whether a wallet has open picks off the board, which only a read of the signed-in season settles. */
function openElsewhere(wallet: Wallet, next: Published): boolean {
  const board = new Set(partsOf(next).map(p => p.event?.slug));
  return openSlugs(wallet).some(slug => !board.has(slug));
}

/**
 * Every board event's lists, the first event's first, once the server has
 * found picks in them to settle; those it settled as `empty` count as empty.
 * Null until then, or while a file it settled from doesn't load here, so the
 * picks wait for the next read rather than settle on less than it had.
 */
async function boardLists(event: EventState): Promise<Listed | null> {
  if (event.listed.length === 0 && !event.hits) {
    return null;
  }
  const ids = [event.rk9Id, ...(event.with ?? []).map(w => w.rk9Id)];
  const lists = await Promise.all(ids.map(fetchLists));
  const empty = new Set(event.empty);
  const missing = lists.some((l, i) => l === null && !empty.has(ids[i]));
  return missing ? null : { lists: lists.map(l => l ?? NO_LISTS), tiers: event.listed };
}

/** The published markets and lists of every event the local wallet has open picks on. */
async function settlementFor(wallet: Wallet, current: Published | null) {
  const markets = new Map<string, Market>();
  const lists = new Map<string, Listed>();
  for (const slug of openSlugs(wallet)) {
    const here = partsOf(current).find(p => p.event?.slug === slug);
    const part = here ?? (await fetchPublished(slug));
    const event = part?.event;
    for (const m of part?.markets ?? []) {
      markets.set(`${slug}:${m.id}`, m);
    }
    const listed = event ? await boardLists(event) : null;
    if (listed) {
      lists.set(slug, listed);
    }
  }
  return { markets, lists };
}

type Priced = Pick<Book, 'decks' | 'cards' | 'revision'>;

/** The board's decks and cards, priced on every event's book: the first event's and those of the rest of its weekend. */
async function boardCards(event: EventState, fresh = false): Promise<Priced> {
  const board = [event, ...(event.with ?? [])];
  const books = await Promise.all(board.map(e => fetchBook(e.slug, fresh)));
  const known = books.every(b => b !== null) ? (books as CardBook[]) : null;
  const book = known
    ? boardBook(
        known,
        board.map(e => e.kind)
      )
    : { decks: [], shares: [], cards: [] };
  return { decks: deckList(book), cards: cardList(book), revision: book.revision ?? '' };
}

/** What the server has decided on the board: each event's markets settled, lists in and picks paid. */
const decidedOf = (next: Published) =>
  partsOf(next)
    .flatMap(({ event, markets }) => {
      const settled = markets.filter(m => m.status !== 'open').length;
      return event ? [`${event.slug}:${event.listed.join('+')}:${event.settling ? 1 : 0}:${settled}`] : [];
    })
    .join();

/** The published board with a pick's moved market in place, or added once a pick opens it, on the event the pick was on. */
function withMarket(current: Published, slug: unknown, moved: Market): Published {
  const placed = (markets: Market[]) =>
    markets.some(m => m.id === moved.id) ? markets.map(m => (m.id === moved.id ? moved : m)) : [...markets, moved];
  const update = (part: Part): Part => (part.event?.slug === slug ? { ...part, markets: placed(part.markets) } : part);
  return { ...current, ...update(current), more: current.more.map(update) };
}

/** Each followed event's priced field, by slug; an event without one yet is left out. */
async function fieldsOf(next: Published): Promise<Map<string, FeaturedFile>> {
  const slugs = partsOf(next).flatMap(p => (p.event && !p.event.finished ? [p.event.slug] : []));
  const read = await Promise.all(slugs.map(slug => fetchField(slug).catch(() => null)));
  return new Map(slugs.flatMap((slug, i) => (read[i] ? [[slug, read[i]] as const] : [])));
}

/** Each followed event's priced field, read again with every read of the season. */
function createFields(published: Accessor<Published | null>) {
  const [fields, setFields] = createSignal<ReadonlyMap<string, FeaturedFile>>(new Map());
  const loadFields = async (next: Published) => setFields(await fieldsOf(next));
  // Quoted from the fields apart from the wallet and card book, which change far more often than a field's thousands of quotes.
  const parts = createMemo(() => partsOf(published()).map(p => withField(p, fields().get(p.event?.slug ?? ''))));
  /** Reads the fields again while an event is between rounds and its field is missing or priced before the latest results. */
  const reprice = async () => {
    const next = published();
    const waiting = ({ event }: Part) => {
      const field = event && fields().get(event.slug);
      return Boolean(event?.complete && !event.finished && !inCut(event) && !(field && fieldCurrent(event, field)));
    };
    if (next && partsOf(next).some(waiting)) {
      await loadFields(next);
    }
  };
  return { parts, loadFields, reprice };
}

/** Opens a player's market on the server for a local pick on it, and holds it as the server does. */
function opener(hold: (slug: string, market: Market) => void) {
  return async (slug: string, id: string) => {
    const market = await openMarket(slug, id);
    if (market) {
      hold(slug, market);
    }
    return market;
  };
}

/**
 * An event's markets with every player in its field: those nobody has opened
 * yet quoted from it (sync `fieldMarkets`), and the players in the field's
 * order, best chance of the cut first, after the event's other markets.
 */
function withField(part: Part, field: FeaturedFile | undefined): Part {
  const { event } = part;
  if (!event || !field) {
    return part;
  }
  const unopened = fieldMarkets(event, field, new Set(part.markets.map(m => m.id)));
  const rank = new Map(field.players.map((p, i) => [p.key, i]));
  const order = (m: Market) => (isPlayerMarket(m) ? (rank.get(m.keys?.[0] ?? '') ?? rank.size) : -1);
  return { ...part, markets: [...part.markets, ...unopened].sort((x, y) => order(x) - order(y)) };
}

/** One event's view of the board: its state and markets. */
function scopedBook(all: Book, slug: string): Book {
  const part = all.parts.find(p => p.event?.slug === slug);
  return { ...all, event: part?.event ?? null, upcoming: part?.upcoming ?? null, markets: part?.markets ?? [] };
}

/** The board as the screens read it: what the server published, the card book, and the wallet once it's known. */
function bookOf(published: Published | null, parts: Part[], cards: Priced, wallet: Wallet | null): Book {
  const events = parts.flatMap(p => (p.event ? [p.event] : []));
  return {
    season: published?.season ?? '',
    event: published?.event ?? null,
    upcoming: published?.upcoming ?? null,
    markets: parts[0]?.markets ?? [],
    parts,
    events,
    ...cards,
    wallet: wallet ?? newWallet('')
  };
}

/**
 * Asks who is signed in, and asks again after a failure, waiting twice as long
 * each time up to the refresh, so neither season starts on a guess. `then`
 * runs after every answer or failure. Returns a stop.
 */
function askWho(then: (answer: Me | null) => Promise<void>): () => void {
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const ask = async (wait: number) => {
    const answer = await fetchMe();
    await then(answer);
    retry = answer || stopped ? undefined : setTimeout(() => void ask(Math.min(wait * 2, RETRY_MOST_MS)), wait);
  };
  void ask(RETRY_MS);
  return () => {
    stopped = true;
    clearTimeout(retry);
  };
}

/**
 * Looks at the board's live index each minute while the page is visible, and
 * when shown again after hidden, and reads the season when the index moved or
 * after `QUIET_LOOKS` looks without; `read` gets the version it saw. A field
 * still priced before the latest results is read again on every look
 * (`reprice`), since it's written after the index. Returns a stop.
 */
function followLive(
  board: Accessor<Published | null>,
  read: (version: string) => Promise<void>,
  reprice: () => Promise<void>
): () => void {
  let quiet = 0;
  const look = async () => {
    const live = await lookLive(board());
    quiet += 1;
    if (live.behind || quiet >= QUIET_LOOKS) {
      quiet = 0;
      await read(live.version);
    } else {
      await reprice();
    }
  };
  const visible = () => void (document.hidden ? undefined : look());
  document.addEventListener('visibilitychange', visible);
  const timer = setInterval(visible, LOOK_MS);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', visible);
  };
}

/**
 * The wallet after a pick's answer: as it landed, or read again when it no
 * longer covered the pick, unless another answer changed it during the read.
 */
async function walletAfter(answer: Awaited<ReturnType<typeof postPick>>, wallet: Accessor<Wallet | null>) {
  if (answer.ok) {
    return answer.wallet;
  }
  const held = wallet();
  const read = answer.reason === 'funds' ? await fetchMine() : null;
  return read && wallet() === held ? read : wallet();
}

/** The leaderboard, read once and again only after a settlement (`decided`); undefined until the first read. */
function createLeaders(decided: Accessor<string | null>) {
  const [leaders, setLeaders] = createSignal<Leaders | null>();
  let readAt: string | null | undefined;
  const readLeaders = async () => {
    const at = decided();
    if (leaders() && at === readAt) {
      return;
    }
    readAt = at;
    setLeaders(await fetchLeaders(at ?? ''));
  };
  return { leaders, readLeaders };
}

const CLOSED = { ok: false, reason: 'closed' } as const;
const UNSAVED = { ok: false, reason: 'unsaved' } as const;

export function createDraftStore() {
  const [published, setPublished] = createSignal<Published | null>(null);
  const [cards, setCards] = createSignal<Priced>({ decks: [], cards: [], revision: '' });
  /** What the server has decided so far, which changes with every settlement. */
  const [decided, setDecided] = createSignal<string | null>(null);
  // Unknown until the server says who is signed in and which season it is, so neither season shows the other's balance.
  const [wallet, setWallet] = createSignal<Wallet | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const { parts, loadFields, reprice } = createFields(published);
  const [me, setMe] = createSignal<Me | null>(null);
  const signedIn = () => Boolean(me()?.handle);
  let local: ReturnType<typeof localSeason> | null = null;

  const book: Accessor<Book> = createMemo(() => bookOf(published(), parts(), cards(), wallet()));

  /**
   * A local season settles here. A signed-in one is read back from the server,
   * which settled it, when the board's settlements change, and on every read
   * while it has open picks off the board, which the board can't show settling.
   */
  const settle = async (next: Published) => {
    // Neither season starts until the server says who is signed in.
    if (!me()) {
      return;
    }
    const now = decidedOf(next);
    if (signedIn()) {
      const held = wallet();
      if (now !== decided() || !held || openElsewhere(held, next)) {
        setWallet((await fetchMine()) ?? wallet());
      }
      setDecided(now);
      return;
    }
    setDecided(now);
    // A season is only started once there is one, and a new one starts fresh; with nothing scheduled the saved one is left alone.
    if (next.season && next.season !== local?.season) {
      local?.stop();
      local = localSeason(next.season, setWallet);
    }
    const { markets, lists } = await settlementFor(book().wallet, next);
    await local?.run(w => ({ wallet: settleWallet(w, markets, lists), result: undefined }), undefined);
  };

  /** The card book of the event it was last loaded for, so a refresh loads it once. */
  let cardsFor = '';
  const loadCards = async (event: EventState, fresh = false) => {
    cardsFor = event.slug;
    setCards(await boardCards(event, fresh));
  };

  let version = '';
  /** Reads the season at the live version last seen (`seen`), or takes a read already under way; the board shows before its card book arrives. */
  const refresh = async (reading?: Promise<Published | null>, seen = version) => {
    version = seen;
    const next = await (reading ?? fetchPublished(undefined, version));
    if (!next) {
      return;
    }
    setPublished(newer(published(), next));
    const { event } = next;
    const cardsDue = event && event.slug !== cardsFor ? loadCards(event) : undefined;
    await Promise.all([cardsDue, settle(next), loadFields(next)]);
  };

  // Signed in or local is settled once, before the first read of the season; the season is asked for alongside.
  onMount(() => {
    let first: Promise<Published | null> | undefined = fetchPublished();
    const stop = askWho(async answer => {
      setMe(answer);
      await refresh(first);
      first = undefined;
    });
    const unfollow = followLive(published, seen => refresh(undefined, seen), reprice);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    onCleanup(() => {
      [stop, unfollow, () => clearInterval(tick), () => local?.stop()].forEach(end => end());
    });
  });

  /** The event and its card book again, past what this page has read lately, after the server refused a pick on older ones. */
  const reloadCards = async () => {
    await refresh();
    const event = published()?.event;
    if (event) {
      await loadCards(event, true);
    }
  };

  /** Holds a market as a pick's answer or its opening has it, on the event it's on. */
  const hold = (slug: unknown, market: Market) => setPublished(current => current && withMarket(current, slug, market));

  /**
   * Sends a signed-in pick. A refusal because the price moved comes with the
   * market as it stands, for the slip to show; one because picks closed reads
   * the board again, and a deck or card pick's the card book. One the wallet
   * no longer covers reads the wallet again, for the slip to show the balance.
   */
  const send = async (body: Record<string, unknown>) => {
    const answer = await postPick(body);
    setWallet(await walletAfter(answer, wallet));
    if (answer.market) {
      hold(body.event, answer.market);
    } else if (!answer.ok && answer.reason === 'moved' && (body.kind === 'card' || body.kind === 'deck')) {
      void reloadCards();
    } else if (!answer.ok && (answer.reason === 'moved' || answer.reason === 'closed')) {
      void refresh();
    }
    return answer;
  };

  /** Whether the season's wallet is known yet. */
  const loaded = () => wallet() !== null;
  const base = { now, me, signedIn, decided, loaded, ...createLeaders(decided) };
  const take = ({ on }: { on: Accessor<Book> }) => ({
    ...base,
    book: on,
    ...actions({ book: on, signedIn, local: () => local, send, open: opener(hold) })
  });

  /** One event of the board as a store of its own, for its players and tables. */
  const scope = (slug: string) => {
    const on = createMemo(() => scopedBook(book(), slug));
    return take({ on });
  };

  return { ...take({ on: book }), scope };
}

interface Actions {
  book: Accessor<Book>;
  signedIn: Accessor<boolean>;
  local: () => ReturnType<typeof localSeason> | null;
  send: (body: Record<string, unknown>) => Promise<Posted>;
  open: (slug: string, id: string) => Promise<Market | null>;
}

/**
 * A signed-in change's answer: the open pick on its outcome as the server now
 * holds it, or none once cancelled. A pick the answer doesn't hold wasn't saved.
 */
function changed<P>(answer: Posted, order: Restake, find: (wallet: Wallet) => P | undefined) {
  if (!answer.ok) {
    return answer;
  }
  const pick = find(answer.wallet) ?? null;
  const cancelled = order.total === true && order.stake === 0;
  return pick || cancelled ? { ok: true as const, pick } : UNSAVED;
}

/** Picks and the house offer, signed in through the server or local in this browser. */
function actions({ book, signedIn, local, send, open }: Actions) {
  /** A signed-in pick; a player's first opens their market at the field it was quoted on. */
  const sendPick = async (event: EventState, order: Order): Promise<PlaceResult> => {
    const answer = await send({ event: event.slug, kind: 'market', ...order });
    // The newest open pick there: a pick merges into none on a match market, or from before a reprice.
    const mine = (p: MarketPick) => p.slug === event.slug && p.market === order.market && p.outcome === order.outcome;
    return changed(answer, order, w => w.picks.filter(p => !p.result && mine(p)).at(-1));
  };

  /**
   * A local pick, on the market as published, or opened on the server first
   * if nobody has, so it settles there; at another price than the one
   * quoted, the slip quotes again.
   */
  const localPlace = async (event: EventState, order: Order, quoted: Market | undefined): Promise<PlaceResult> => {
    const market = quoted?.unopened ? ((await open(event.slug, quoted.id)) ?? undefined) : quoted;
    if (!market) {
      return CLOSED;
    }
    if (market.version === 0 && order.priced !== undefined && (market.pricedAt ?? 0) !== order.priced) {
      return { ok: false, reason: 'moved' };
    }
    return local()?.run(w => localPick(w, { event }, market, order), UNSAVED) ?? CLOSED;
  };

  const place = async (order: Order): Promise<PlaceResult> => {
    const { event, markets } = book();
    if (!event || (!signedIn() && !local())) {
      return CLOSED;
    }
    const quoted = markets.find(m => m.id === order.market);
    return signedIn() ? sendPick(event, order) : localPlace(event, order, quoted);
  };

  const placeDeck = async (order: DeckOrder): Promise<DeckPlaceResult> => {
    const { event, events, revision } = book();
    if (!event) {
      return CLOSED;
    }
    if (signedIn()) {
      const answer = await send({ event: event.slug, kind: 'deck', ...order, revision });
      return changed(answer, order, w => openDeckPick(w, event.slug, order.deck, order.tier));
    }
    const deck = book().decks.find(d => d.label === order.deck);
    return local()?.run(w => localDeck(w, { event, board: events }, deck, order), UNSAVED) ?? CLOSED;
  };

  const placeCard = async (order: CardOrder): Promise<CardPlaceResult> => {
    const { event, events } = book();
    if (!event) {
      return CLOSED;
    }
    if (signedIn()) {
      const revision = cardRevision(book().revision, event);
      const answer = await send({ event: event.slug, kind: 'card', ...order, revision });
      return changed(answer, order, w => openCardPick(w, event.slug, order.card, order.exact));
    }
    const card = book().cards.find(c => c.uid === order.card);
    return local()?.run(w => localCard(w, { event, board: events }, card, order), UNSAVED) ?? CLOSED;
  };

  /** True when the offer was taken; false if another tab, or a close, got there first. */
  const claimHouse = async (): Promise<boolean> => {
    const { event, events } = book();
    const card = book().cards.find(c => c.name === HOUSE_CARD);
    if (!event || !card) {
      return false;
    }
    if (signedIn()) {
      return (await send({ event: event.slug, kind: 'house' })).ok;
    }
    return local()?.run(w => localHouse(w, events, card), false) ?? false;
  };

  return { place, placeDeck, placeCard, claimHouse };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
/** One event's store, from `scope`: the same picks and reads, on that event. */
export type EventStore = Omit<DraftStore, 'scope'>;
