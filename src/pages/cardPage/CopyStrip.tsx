import { A } from '@solidjs/router';
import { For, type JSX, Match, Switch } from 'solid-js';
import { copyBucketLabel } from '../../lib/format';
import { formatWholePct } from './model';
import type { CopyRow } from './playedInModel';

interface CopyStripProps {
  rows: CopyRow[];
  /** The rows the bar draws, when it leaves some out; the key keeps every row. */
  bar?: CopyRow[];
  /** Decks in scope; every share is over these. */
  total: number;
  /** The picked count, while the key filters the lists below. */
  picked?: number | null;
  onPick?: (copies: number) => void;
  /** Where a count's lists are, when the key links out instead of filtering. */
  href?: (copies: number) => string;
  compact?: boolean;
}

/** Each count keeps one shade everywhere: marigold deepening from 1× to 4×, 0× grey. */
const shade = (copies: number): string => `cs-c${Math.min(copies, 4)}`;

/**
 * A card's decks by copy count as one bar split by count, over a key of
 * counts and shares. The deck counts sit in each count's tooltip. Pointing at
 * a count fades the rest of the bar; picking one keeps it lit.
 */
export function CopyStrip(props: CopyStripProps) {
  const share = (row: CopyRow) => (100 * row.decks) / (props.total || 1);
  const tip = (row: CopyRow) => copyBucketLabel(row.copies, share(row), row.decks);
  const isPicked = (row: CopyRow) => props.picked === row.copies;
  return (
    <div
      class='copy-strip'
      classList={{ 'is-compact': props.compact, 'has-pick': props.picked !== null && props.picked !== undefined }}
    >
      <div class='cs-bar' aria-hidden='true'>
        <For each={props.bar ?? props.rows}>
          {row => (
            <span
              class={`cs-seg ${shade(row.copies)}`}
              classList={{ 'is-on': isPicked(row) }}
              style={{ 'flex-grow': row.decks }}
              title={tip(row)}
            />
          )}
        </For>
      </div>
      <div class='cs-key'>
        <For each={props.rows}>
          {row => (
            <KeyItem row={row} tip={tip(row)} picked={isPicked(row)} onPick={props.onPick} href={props.href}>
              <span class='cs-swatch' />
              <b>{row.copies}×</b>
              <span class='cs-share'>{formatWholePct(share(row))}</span>
            </KeyItem>
          )}
        </For>
      </div>
    </div>
  );
}

function KeyItem(props: {
  row: CopyRow;
  tip: string;
  picked: boolean;
  onPick?: (copies: number) => void;
  href?: (copies: number) => string;
  children: JSX.Element;
}) {
  const cls = () => `cs-item ${shade(props.row.copies)}`;
  return (
    <Switch
      fallback={
        <span class={cls()} title={props.tip}>
          {props.children}
        </span>
      }
    >
      <Match when={props.onPick}>
        {onPick => (
          <button
            type='button'
            class={cls()}
            classList={{ 'is-on': props.picked }}
            aria-pressed={props.picked}
            title={props.tip}
            onClick={() => onPick()(props.row.copies)}
          >
            {props.children}
          </button>
        )}
      </Match>
      <Match when={props.href}>
        {href => (
          <A class={cls()} href={href()(props.row.copies)} title={props.tip}>
            {props.children}
          </A>
        )}
      </Match>
    </Switch>
  );
}
