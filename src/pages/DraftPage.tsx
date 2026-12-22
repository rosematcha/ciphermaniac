import { createEffect, createMemo, createSignal, Match, on, onMount, Show, Switch } from 'solid-js';
import { TabPanel, Tabs } from '@ciphermaniac/design/components/Tabs';
import { isPlayerMarket, latestMatches } from '../../shared/draft/book';
import { SignInDialog, signInFailure, signInTab } from './draft/Account';
import { Leaderboard } from './draft/Leaders';
import { DecksBoard } from './draft/Boards';
import { EventBoards } from './draft/EventBoards';
import { CardsBoard } from './draft/CardsBoard';
import { CardSlip } from './draft/CardSlip';
import { MatchesBoard } from './draft/MatchesBoard';
import { DeckSheet, PlayerSheet } from './draft/PickSheets';
import { PlayersBoard } from './draft/PlayersBoard';
import { DraftHeader, MyPicks } from './draft/Panels';
import type { Selection } from './draft/Slip';
import { createDraftStore } from './draft/store';
import '../styles/pages/draft.css';

type Tab = 'decks' | 'cards' | 'players' | 'matches' | 'mine' | 'leaders';

const DECKS = { value: 'decks' as const, label: 'Decks' };
const CARDS = { value: 'cards' as const, label: 'Cards' };
const MINE = { value: 'mine' as const, label: 'My picks' };
const LEADERS = { value: 'leaders' as const, label: 'Leaderboard' };

/**
 * Draft (/tools/draft): a fantasy take on live events with play money. Pick
 * decks and featured players to make day 2, the top 128 or the top cut, cards
 * that turn up there, and top tables, on the event the live schedule is on; prices move with
 * signed-in picks and everything settles from the event's rounds and lists.
 * Without an account the season is kept in this browser and never ranked.
 */
export function DraftPage() {
  const store = createDraftStore();
  const [tab, setTab] = createSignal<Tab>(signInTab() ?? 'decks');
  // A locked tab's hint, shown under the strip: on a phone the strip scrolls sideways and clips the tab's own bubble.
  const [hint, setHint] = createSignal('');
  const [selection, setSelection] = createSignal<Selection | null>(null);
  // The control that opened sign-in, which takes focus back when it closes.
  const [signingIn, setSigningIn] = createSignal<HTMLElement | null>(null);
  const failure = signInFailure();
  // Memos, so the tab options are rebuilt only when Players or Matches unlocks, and the focused tab outlasts other updates.
  const hasPlayers = createMemo(() => store.book().parts.some(p => p.markets.some(isPlayerMarket)));
  const hasMatches = createMemo(() => store.book().parts.some(p => latestMatches(p.markets).length > 0));

  onMount(() => {
    document.title = 'Pokémon TCG regional draft | Ciphermaniac';
  });
  // The next event drops whatever the slip was showing; the first one arriving on load leaves the tab alone.
  const eventSlug = createMemo(() => store.book().event?.slug);
  createEffect(
    on(eventSlug, (slug, before) => {
      if (before !== undefined && slug !== before) {
        setSelection(null);
        setTab('decks');
      }
    })
  );

  // Only Players and Matches are rebuilt, so the other tabs keep their buttons, and focus, when one unlocks.
  const options = createMemo(() => [
    DECKS,
    CARDS,
    { value: 'players' as const, label: 'Players', locked: hasPlayers() ? undefined : 'Opens when round 1 pairs' },
    { value: 'matches' as const, label: 'Matches', locked: hasMatches() ? undefined : 'Opens when a round pairs' },
    MINE,
    LEADERS
  ]);
  // A pick opens under its row, so another tab drops it.
  const selectTab = (next: Tab) => {
    setTab(next);
    setSelection(null);
  };
  // Pressing a locked tab shows its hint, and pressing it again hides it, as its bubble does.
  const onTabsClick = (e: MouseEvent) => {
    const said = (e.target as Element).closest('.tab-locked button')?.getAttribute('aria-description') ?? '';
    setHint(said === hint() ? '' : said);
  };
  // Card, deck and player picks open in a dialog; match picks open under their row.
  // By card or deck, so the dialog stays put while the book refreshes under it.
  const cardPick = createMemo(
    () => {
      const sel = selection();
      return sel?.market.startsWith('card:') ? store.book().cards.find(c => c.uid === sel.market.slice(5)) : undefined;
    },
    undefined,
    { equals: (a, b) => a?.uid === b?.uid }
  );
  const deckPick = createMemo(
    () => {
      const sel = selection();
      return sel?.market.startsWith('deck:')
        ? store.book().decks.find(d => `deck:${d.label}` === sel.market)
        : undefined;
    },
    undefined,
    { equals: (a, b) => a?.label === b?.label }
  );
  const playerPick = createMemo(
    () => {
      const sel = selection();
      return sel?.market.startsWith('player:') ? sel : undefined;
    },
    undefined,
    { equals: (a, b) => a?.market === b?.market && a?.slug === b?.slug }
  );
  const board = { store, selected: null as Selection | null, onPick: setSelection };

  return (
    <>
      <DraftHeader store={store} quiet={selection() !== null} />
      <Show when={failure}>
        <p class='dr-narrow dr-error' role='alert'>
          {failure}
        </p>
      </Show>
      <div class='dr-tabs dr-narrow' onClick={onTabsClick} onFocusOut={() => setHint('')}>
        <Tabs id='draft-tabs' options={options()} selected={tab()} onSelect={selectTab} ariaLabel='Draft' />
        <Show when={hint()}>
          <p class='dr-tab-hint' aria-hidden='true'>
            {hint()}
          </p>
        </Show>
      </div>
      <TabPanel tabs='draft-tabs' selected={tab()}>
        <Switch>
          <Match when={tab() === 'decks'}>
            <DecksBoard {...board} selected={selection()} />
          </Match>
          <Match when={tab() === 'cards'}>
            <CardsBoard {...board} selected={selection()} />
          </Match>
          <Match when={tab() === 'players'}>
            <EventBoards {...board} selected={selection()} Board={PlayersBoard} />
          </Match>
          <Match when={tab() === 'matches'}>
            <EventBoards {...board} selected={selection()} Board={MatchesBoard} />
          </Match>
          <Match when={tab() === 'mine'}>
            <MyPicks store={store} onSignIn={setSigningIn} />
          </Match>
          <Match when={tab() === 'leaders'}>
            <Leaderboard store={store} onSignIn={setSigningIn} />
          </Match>
        </Switch>
      </TabPanel>
      {/* Keyed, so the opener outlives the dialog's close and takes focus back. */}
      <Show when={signingIn()} keyed>
        {opener => (
          <Show when={store.me()}>
            {me => <SignInDialog me={me()} tab={tab()} opener={opener} onClose={() => setSigningIn(null)} />}
          </Show>
        )}
      </Show>
      <Show when={cardPick()} keyed>
        {card => <CardSlip store={store} card={card} onClose={() => setSelection(null)} />}
      </Show>
      <Show when={deckPick()} keyed>
        {deck => <DeckSheet store={store} deck={deck} onClose={() => setSelection(null)} />}
      </Show>
      <Show when={playerPick()} keyed>
        {sel => (
          <PlayerSheet
            store={sel.slug ? store.scope(sel.slug) : store}
            selection={sel}
            onClose={() => setSelection(null)}
          />
        )}
      </Show>
    </>
  );
}
