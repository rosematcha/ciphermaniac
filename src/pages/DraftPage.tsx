import { createEffect, createMemo, createSignal, Match, on, onMount, Show, Switch } from 'solid-js';
import { TabPanel, Tabs } from '@ciphermaniac/design/components/Tabs';
import { DecksBoard } from './draft/Boards';
import { matchMarkets } from './draft/book';
import { CardsBoard } from './draft/CardsBoard';
import { CardSlip } from './draft/CardSlip';
import { MatchesBoard } from './draft/MatchesBoard';
import { PlayersBoard } from './draft/PlayersBoard';
import { DraftHeader, MyPicks } from './draft/Panels';
import type { Selection } from './draft/Slip';
import { createDraftStore } from './draft/store';
import '../styles/pages/draft.css';

type Tab = 'decks' | 'cards' | 'players' | 'matches' | 'mine';

const DECKS = { value: 'decks' as const, label: 'Decks' };
const CARDS = { value: 'cards' as const, label: 'Cards' };
const PLAYERS = { value: 'players' as const, label: 'Players' };
const MINE = { value: 'mine' as const, label: 'My picks' };

/**
 * Draft (/tools/draft), a prototype: a fantasy take on live events with play money.
 * Pick the winning deck, cards that turn up in the cut or day 2, featured
 * players and top tables; prices move with the crowd and picks settle from the event.
 * This build runs a made-up event in the browser so every rule can be tried
 * without an account.
 */
export function DraftPage() {
  const store = createDraftStore();
  const [tab, setTab] = createSignal<Tab>('decks');
  const [selection, setSelection] = createSignal<Selection | null>(null);
  // A memo, so the tab options are rebuilt only when Matches unlocks, and the focused tab outlasts other updates.
  const hasMatches = createMemo(() => matchMarkets(store.book()).length > 0);

  onMount(() => {
    document.title = 'Draft — Ciphermaniac';
  });
  // A new event or a fresh start drops whatever the slip was showing.
  const eventSeed = createMemo(() => store.book().event.seed);
  createEffect(
    on(
      eventSeed,
      () => {
        setSelection(null);
        setTab('decks');
      },
      { defer: true }
    )
  );

  // Only Matches is rebuilt, so the other tabs keep their buttons, and focus, when it unlocks.
  const options = createMemo(() => [
    DECKS,
    CARDS,
    PLAYERS,
    { value: 'matches' as const, label: 'Matches', locked: hasMatches() ? undefined : 'Opens when a round pairs' },
    MINE
  ]);
  // A pick opens under its row, so another tab drops it.
  const selectTab = (next: Tab) => {
    setTab(next);
    setSelection(null);
  };
  // Card picks open in a dialog; the rest open under their row.
  const cardPick = () => (selection()?.market.startsWith('card:') ? selection() : null);
  const board = { store, selected: null as Selection | null, onPick: setSelection };

  return (
    <>
      <DraftHeader store={store} quiet={selection() !== null} />
      <div class='dr-tabs dr-narrow'>
        <Tabs id='draft-tabs' options={options()} selected={tab()} onSelect={selectTab} ariaLabel='Draft' />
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
            <PlayersBoard {...board} selected={selection()} />
          </Match>
          <Match when={tab() === 'matches'}>
            <MatchesBoard {...board} selected={selection()} />
          </Match>
          <Match when={tab() === 'mine'}>
            <MyPicks store={store} />
          </Match>
        </Switch>
      </TabPanel>
      <Show when={cardPick()} keyed>
        {sel => <CardSlip store={store} card={Number(sel.market.slice(5))} onClose={() => setSelection(null)} />}
      </Show>
    </>
  );
}
