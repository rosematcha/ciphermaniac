/**
 * The season's leaderboard: every signed-in season by points and riding, with
 * each player's net on the weekend's board beside it, sortable by either and
 * paged in twenties. A player's row opens their settled picks: the season's,
 * or the weekend's once it's done.
 * @module src/pages/draft/Leaders
 */

import { createEffect, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { Skeleton } from '@ciphermaniac/design/components/Skeleton';
import { SortTh } from '@ciphermaniac/design/components/SortTh';
import { places } from '../../../shared/draft/board';
import { Pagination } from '../../components/Pagination';
import type { OpenSignIn } from './Account';
import { fetchPicks, type Leader, type Leaders, type PlayerPicks } from './data';
import { iconsIn, type IconsOf, rowsOf, RowsTable } from './Panels';
import { Sheet } from './Sheet';
import type { EventStore } from './store';
import { points, signed } from './view';

const PAGE = 20;

type By = 'season' | 'week';

interface Placed {
  row: Leader;
  rank: number;
}

/** The rows in the sorted column's order with their places there; by the weekend, only those with a pick on it. */
function placedBy(board: Leaders, by: By): Placed[] {
  if (by === 'season') {
    return board.top.map(row => ({ row, rank: row.rank }));
  }
  const net = (row: Leader) => row.week ?? 0;
  const rows = board.top.filter(row => typeof row.week === 'number').sort((a, b) => net(b) - net(a));
  const ranks = places(rows.map(net));
  return rows.map((row, i) => ({ row, rank: ranks[i] }));
}

/** Your own row: on the board, or by the season before the board has your first pick. */
function ownOf(board: Leaders, placed: Placed[], by: By): Placed | undefined {
  const { mine } = board;
  const listed = mine ? placed.find(p => p.row.handle === mine.handle) : undefined;
  return listed ?? (mine && by === 'season' ? { row: mine, rank: mine.rank } : undefined);
}

interface RowProps {
  placed: Placed;
  mine: boolean;
  /** Opens the player's picks; absent while their rows don't open. */
  onOpen?: (opener: HTMLElement) => void;
  selected: boolean;
}

const weekText = (week: number | null | undefined) => (typeof week === 'number' ? signed(week) : '–');

function LeaderRow(props: RowProps) {
  let opener: HTMLButtonElement | undefined;
  return (
    <tr
      classList={{ 'dr-me': props.mine, 'is-link': Boolean(props.onOpen), 'is-sel': props.selected }}
      aria-current={props.mine ? 'true' : undefined}
      onClick={() => opener && props.onOpen?.(opener)}
    >
      <td class='dr-rank'>{points(props.placed.rank)}</td>
      <td>
        <Show when={props.onOpen} fallback={props.placed.row.handle}>
          <button ref={opener} type='button' class='dr-open' aria-haspopup='dialog'>
            <span class='row-caret' classList={{ open: props.selected }} aria-hidden='true'>
              ▸
            </span>
            {props.placed.row.handle}
          </button>
        </Show>
      </td>
      <td class='num'>{points(props.placed.row.points)}</td>
      <td class='num'>{weekText(props.placed.row.week)}</td>
    </tr>
  );
}

/** One player's settled picks under each weekend's name; only `slugs`' when given. */
function groupsOf(answer: PlayerPicks, slugs: readonly string[] | null, iconsOf: IconsOf) {
  const named = new Map<string, string[]>();
  for (const event of answer.events.filter(e => !slugs || slugs.includes(e.slug))) {
    named.set(event.name, [...(named.get(event.name) ?? []), event.slug]);
  }
  const { wallet } = answer;
  return [...named].flatMap(([name, at]) => {
    const on = (pick: { slug: string }) => at.includes(pick.slug);
    const rows = rowsOf(
      {
        ...wallet,
        picks: wallet.picks.filter(on),
        deckPicks: wallet.deckPicks.filter(on),
        cardPicks: wallet.cardPicks.filter(on),
        house: wallet.house.filter(on)
      },
      iconsOf
    ).settled;
    return rows.length ? [{ name, rows }] : [];
  });
}

interface Opened {
  handle: string;
  opener: HTMLElement;
  /** The weekend's events when opened from its column; null for the season. */
  slugs: string[] | null;
}

/** A player's settled picks, in the card pick's dialog: the weekend's or the season's. */
function PicksDialog(props: { store: EventStore; season: string; opened: Opened; onClose: () => void }) {
  const [picks] = createResource(() => fetchPicks(props.opened.handle, props.season, props.store.decided() ?? ''));
  const groups = () => {
    const answer = picks();
    return answer ? groupsOf(answer, props.opened.slugs, iconsIn(props.store)) : [];
  };
  return (
    <Sheet
      label={`${props.opened.handle}'s picks`}
      class='dr-signin dr-their-picks'
      back={() => props.opened.opener.focus()}
      onClose={props.onClose}
    >
      <h2 class='dr-signin-head'>{props.opened.handle}</h2>
      <div>
        <Show when={!picks.loading} fallback={<Skeleton height='160px' />}>
          <Show when={picks()} fallback={<p class='dr-empty'>These picks didn't load. Try again later.</p>}>
            <Show when={groups().length > 0} fallback={<p class='dr-empty'>No settled picks yet.</p>}>
              <For each={groups()}>
                {group => (
                  <>
                    <h3 class='dr-h3'>{group.name}</h3>
                    <RowsTable rows={group.rows} settled />
                  </>
                )}
              </For>
            </Show>
          </Show>
        </Show>
      </div>
      <button type='button' class='btn btn-ghost dr-signin-cancel' onClick={() => props.onClose()}>
        Close
      </button>
    </Sheet>
  );
}

/** The weekend column's head: sortable once the board has a pick, Last weekend once it's done. */
function WeekHead(props: { board: Leaders; by: By; onSort: () => void }) {
  return (
    <Show
      when={props.board.weekend}
      fallback={
        <th scope='col' class='num dr-week-off'>
          This weekend
        </th>
      }
    >
      {weekend => (
        <SortTh class='num' sort={props.by === 'week' ? 'descending' : 'none'} onSort={props.onSort}>
          {weekend().done ? 'Last weekend' : 'This weekend'}
        </SortTh>
      )}
    </Show>
  );
}

/** The ranked rows, a page at a time, with your own after a gap when it's off the page. */
function LeaderTable(props: { store: EventStore; board: Leaders }) {
  const [by, setBy] = createSignal<By>('season');
  const [page, setPage] = createSignal(1);
  const [opened, setOpened] = createSignal<Opened | null>(null);
  const sortBy = (next: By) => {
    setBy(next);
    setPage(1);
  };
  // By the season until the weekend has a pick to sort by.
  const sorted = (): By => (props.board.weekend ? by() : 'season');
  const placed = () => placedBy(props.board, sorted());
  const pages = () => Math.max(1, Math.ceil(placed().length / PAGE));
  const shown = () => placed().slice((Math.min(page(), pages()) - 1) * PAGE, Math.min(page(), pages()) * PAGE);
  const own = () => ownOf(props.board, placed(), sorted());
  const away = () => {
    const mine = own();
    return mine && !shown().some(p => p.row.handle === mine.row.handle) ? mine : null;
  };
  // The season's rows open any time; the weekend's once its events are done, so no open pick shows.
  const opens = () => sorted() === 'season' || Boolean(props.board.weekend?.done);
  const open = (handle: string) => (opener: HTMLElement) =>
    setOpened({ handle, opener, slugs: sorted() === 'week' ? (props.board.weekend?.slugs ?? []) : null });
  const row = (p: Placed): JSX.Element => (
    <LeaderRow
      placed={p}
      mine={p.row.handle === props.board.mine?.handle}
      onOpen={opens() ? open(p.row.handle) : undefined}
      selected={opened()?.handle === p.row.handle}
    />
  );
  const gap = () => (
    <tr class='dr-gap'>
      <td colspan={4}>…</td>
    </tr>
  );
  const above = () => (away()?.rank ?? Infinity) < (shown()[0]?.rank ?? 0);
  return (
    <>
      <div class='table-wrap dr-table'>
        <table class='data dr-leaders'>
          <thead>
            <tr>
              <th scope='col' class='dr-rank'>
                Rank
              </th>
              <th scope='col' classList={{ 'dr-player': opens() }}>
                Player
              </th>
              <SortTh class='num' sort={sorted() === 'season' ? 'descending' : 'none'} onSort={() => sortBy('season')}>
                Points and riding
              </SortTh>
              <WeekHead board={props.board} by={sorted()} onSort={() => sortBy('week')} />
            </tr>
          </thead>
          <tbody>
            <Show when={above() && away()}>{mine => [row(mine()), gap()]}</Show>
            <For each={shown()}>{row}</For>
            <Show when={!above() && away()}>{mine => [gap(), row(mine())]}</Show>
          </tbody>
        </table>
      </div>
      <Show when={pages() > 1}>
        <Pagination page={Math.min(page(), pages())} totalPages={pages()} onChange={setPage} />
      </Show>
      {/* Keyed, so the dialog keeps what it opened from while it closes and hands focus back. */}
      <Show when={opened()} keyed>
        {o => (
          <PicksDialog store={props.store} season={props.board.season} opened={o} onClose={() => setOpened(null)} />
        )}
      </Show>
    </>
  );
}

/**
 * The season's signed-in players by points plus what's riding, and the
 * weekend's net; signed out, a note that this season isn't ranked comes
 * first. The store reads it once, and again only after it sees a settlement,
 * keeping the last read on screen meanwhile.
 */
export function Leaderboard(props: { store: EventStore; onSignIn: OpenSignIn }) {
  const leaders = () => props.store.leaders();
  createEffect(() => void props.store.readLeaders());
  return (
    <section class='dr-narrow' aria-labelledby='dr-leaders-head'>
      <Show when={props.store.me() && !props.store.signedIn()}>
        <div class='dr-note'>
          <p>You're not signed in. Signing in starts a new, ranked season; this browser's season stays here.</p>
          <button type='button' class='btn btn-secondary' onClick={e => props.onSignIn(e.currentTarget)}>
            Sign in
          </button>
        </div>
      </Show>
      <Show when={leaders() !== undefined} fallback={<Skeleton height='320px' />}>
        <Show when={leaders()} fallback={<p class='dr-empty'>The leaderboard didn't load. Try again later.</p>}>
          {board => (
            <>
              <div class='dr-leaders-head'>
                <h2 id='dr-leaders-head'>{board().season} season</h2>
                <span>
                  {points(board().players)} {board().players === 1 ? 'player' : 'players'}
                </span>
              </div>
              <Show when={board().top.length > 0} fallback={<p class='dr-empty'>No one is ranked yet.</p>}>
                <LeaderTable store={props.store} board={board()} />
              </Show>
            </>
          )}
        </Show>
      </Show>
    </section>
  );
}
