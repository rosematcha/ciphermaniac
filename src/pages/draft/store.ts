/**
 * Draft's one store: the event, its markets and card book, and the season's
 * wallet, behind one interface whether the season is local or signed in.
 *
 * Both quote from the server's published markets. A signed-in pick goes to
 * the server, which prices it, moves the market and answers with the wallet.
 * A local pick is priced the same way in this browser and moves nothing.
 * Local picks settle here with the same shared code the server settles with,
 * from the published markets and the event's lists.
 * @module src/pages/draft/store
 */

import { type Accessor, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import {
  DECK_ID,
  HOUSE_CARD,
  type ListOutcomes,
  type Market,
  newWallet,
  settleWallet,
  type Wallet
} from '../../../shared/draft/book';
import { type CardInfo, cardList } from '../../../shared/draft/cards';
import type { EventState } from '../../../shared/draft/event';
import type { LiveEvent } from '../../../shared/live/types';
import {
  fetchBook,
  fetchLists,
  fetchMe,
  fetchMine,
  fetchPublished,
  type Me,
  type Posted,
  postPick,
  type Published
} from './data';
import {
  type CardOrder,
  type CardPlaceResult,
  load,
  localCard,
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
  cards: CardInfo[];
  wallet: Wallet;
}

/** How often the published state is read while the page is open. */
const REFRESH_MS = 60_000;
/** How often the clock behind the time-based closes ticks. */
const TICK_MS = 15_000;

/** Every event a wallet has open picks on, for settling. */
function openSlugs(wallet: Wallet): string[] {
  const open = [...wallet.picks, ...wallet.cardPicks, ...wallet.house].filter(p => !p.result);
  return [...new Set(open.map(p => p.slug))];
}

/** The published markets and lists of every event the local wallet has open picks on. */
async function settlementFor(wallet: Wallet, current: Published | null) {
  const markets = new Map<string, Market>();
  const lists = new Map<string, ListOutcomes>();
  for (const slug of openSlugs(wallet)) {
    const published = slug === current?.event?.slug ? current : await fetchPublished(slug);
    const event = published?.event;
    for (const m of published?.markets ?? []) {
      markets.set(`${slug}:${m.id}`, m);
    }
    const listed = event?.listed ? await fetchLists(event.rk9Id) : null;
    if (listed) {
      lists.set(slug, listed);
    }
  }
  return { markets, lists };
}

const CLOSED = { ok: false, reason: 'closed' } as const;
const UNSAVED = { ok: false, reason: 'unsaved' } as const;

export function createDraftStore() {
  const [published, setPublished] = createSignal<Published | null>(null);
  const [cards, setCards] = createSignal<CardInfo[]>([]);
  const [wallet, setWallet] = createSignal<Wallet>(load()?.wallet ?? newWallet(''));
  const [now, setNow] = createSignal(Date.now());
  const [me, setMe] = createSignal<Me | null>(null);
  const signedIn = () => Boolean(me()?.handle);
  let local: ReturnType<typeof localSeason> | null = null;

  const book: Accessor<Book> = createMemo(() => ({
    season: published()?.season ?? '',
    event: published()?.event ?? null,
    upcoming: published()?.upcoming ?? null,
    markets: published()?.markets ?? [],
    cards: cards(),
    wallet: wallet()
  }));

  /** A local season settles here; a signed-in one is read back from the server, which settled it. */
  /** What the server has decided so far; a signed-in season is read again only when it changes. */
  let decided: string | null = null;
  const settle = async (next: Published) => {
    if (signedIn()) {
      const now = `${next.event?.slug}:${next.event?.listed}:${next.markets.filter(m => m.status !== 'open').length}`;
      if (now !== decided) {
        decided = now;
        setWallet((await fetchMine()) ?? wallet());
      }
      return;
    }
    // A season is only started once there is one; with nothing scheduled the saved one is left alone.
    local ??= next.season ? localSeason(next.season, setWallet) : null;
    const { markets, lists } = await settlementFor(wallet(), next);
    await local?.run(w => ({ wallet: settleWallet(w, markets, lists), result: undefined }), undefined);
  };

  const refresh = async () => {
    const next = await fetchPublished();
    const slug = next?.event?.slug;
    if (slug && slug !== published()?.event?.slug) {
      setCards(cardList((await fetchBook(slug)) ?? { decks: [], shares: [], cards: [] }));
    }
    if (next) {
      setPublished(next);
      await settle(next);
    }
  };

  /** Signed in or local is settled once, before the first read of the season. */
  const start = async () => {
    setMe(await fetchMe());
    await refresh();
  };
  onMount(() => {
    void start();
  });
  // A tab in the background reads nothing; it catches up when it's shown again.
  const onShow = () => void (document.hidden ? undefined : refresh());
  document.addEventListener('visibilitychange', onShow);
  const timers = [
    setInterval(() => void (document.hidden ? undefined : refresh()), REFRESH_MS),
    setInterval(() => setNow(Date.now()), TICK_MS)
  ];
  onCleanup(() => {
    timers.forEach(clearInterval);
    document.removeEventListener('visibilitychange', onShow);
    local?.stop();
  });

  /** A signed-in answer: the new wallet, and the market the pick moved. */
  const took = (answer: { wallet: Wallet; market?: Market }) => {
    setWallet(answer.wallet);
    const moved = answer.market;
    const current = published();
    if (moved && current) {
      setPublished({ ...current, markets: current.markets.map(m => (m.id === moved.id ? moved : m)) });
    }
  };

  /** Sends a signed-in pick; a refusal because the price moved reads the market again. */
  const send = async (body: Record<string, unknown>) => {
    const answer = await postPick(body);
    if (answer.ok) {
      took(answer);
    } else if (answer.reason === 'moved') {
      void refresh();
    }
    return answer;
  };

  return { book, now, me, signedIn, ...actions({ book, signedIn, local: () => local, send }) };
}

interface Actions {
  book: Accessor<Book>;
  signedIn: Accessor<boolean>;
  local: () => ReturnType<typeof localSeason> | null;
  send: (body: Record<string, unknown>) => Promise<Posted>;
}

/** Picks and the house offer, signed in through the server or local in this browser. */
function actions({ book, signedIn, local, send }: Actions) {
  const place = async (order: Order): Promise<PlaceResult> => {
    const { event, markets } = book();
    if (!event || (!signedIn() && !local())) {
      return CLOSED;
    }
    if (signedIn()) {
      const answer = await send({ event: event.slug, kind: 'market', ...order });
      const pick = answer.ok ? answer.wallet.picks.at(-1) : undefined;
      return answer.ok ? (pick ? { ok: true, pick } : UNSAVED) : answer;
    }
    const market = markets.find(m => m.id === order.market);
    return local()?.run(w => localPick(w, event, market, order), UNSAVED) ?? CLOSED;
  };

  const placeCard = async (order: CardOrder): Promise<CardPlaceResult> => {
    const { event } = book();
    if (!event) {
      return CLOSED;
    }
    if (signedIn()) {
      const answer = await send({ event: event.slug, kind: 'card', ...order });
      const pick = answer.ok ? answer.wallet.cardPicks.at(-1) : undefined;
      if (!answer.ok) {
        return answer.reason === 'moved' ? CLOSED : { ok: false, reason: answer.reason };
      }
      return pick ? { ok: true, pick } : UNSAVED;
    }
    const card = book().cards.find(c => c.uid === order.card);
    return local()?.run(w => localCard(w, event, card, order), UNSAVED) ?? CLOSED;
  };

  /** True when the offer was taken; false if another tab, or a close, got there first. */
  const claimHouse = async (): Promise<boolean> => {
    const { event, markets } = book();
    const card = book().cards.find(c => c.name === HOUSE_CARD);
    if (!event || !card) {
      return false;
    }
    if (signedIn()) {
      return (await send({ event: event.slug, kind: 'house' })).ok;
    }
    const deck = markets.find(m => m.id === DECK_ID);
    return local()?.run(w => localHouse(w, event, deck, card), false) ?? false;
  };

  return { place, placeCard, claimHouse };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
