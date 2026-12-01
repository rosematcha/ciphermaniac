import { createEffect, createMemo, createSignal, Match, on, onMount, Show, Switch } from 'solid-js';
import { TabPanel, Tabs } from '@ciphermaniac/design/components/Tabs';
import { latestMatches } from '../../shared/draft/book';
import { DecksBoard } from './draft/Boards';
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
 * Draft (/tools/draft): a fantasy take on live events with play money. Pick
 * the winning deck, cards that turn up in the cut or day 2, featured players
 * and top tables, on the event the live schedule is on; prices move with
 * signed-in picks and everything settles from the event's rounds and lists.
 * Without an account the season is kept in this browser and never ranked.
 */
export function DraftPage() {
  const store = createDraftStore();
  const [tab, setTab] = createSignal<Tab>('decks');
  const [selection, setSelection] = createSignal<Selection | null>(null);
  // A memo, so the tab options are rebuilt only when Matches unlocks, and the focused tab outlasts other updates.
  const hasMatches = createMemo(() => latestMatches(store.book().markets).length > 0);

  onMount(() => {
    document.title = 'Draft — Ciphermaniac';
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
  // By card, so the dialog stays put while the book refreshes under it.
  const cardPick = createMemo(
    () => {
      const sel = selection();
      return sel?.market.startsWith('card:') ? store.book().cards.find(c => c.uid === sel.market.slice(5)) : undefined;
    },
    undefined,
    { equals: (a, b) => a?.uid === b?.uid }
  );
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
        {card => <CardSlip store={store} card={card} onClose={() => setSelection(null)} />}
      </Show>
    </>
  );
}
