import { createSignal, For, Show } from 'solid-js';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import type { ListCard } from '../../lib/data/lists';
import type { Venue } from './listsModel';
import type { CardRule, FilterSpec } from './filterModel';

const VENUE_OPTIONS: { value: FilterSpec['venue']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'In person' },
  { value: 'online', label: 'Online' }
];

/** The common finishes, as segments. */
const FINISH_MAIN = [
  { value: 'all', label: 'All' },
  { value: 'top50', label: 'Top 50%' },
  { value: 'top25', label: 'Top 25%' },
  { value: 'top8', label: 'Top 8' },
  { value: 'winner', label: 'Winners' }
];
/** The rest, behind More. */
const FINISH_MORE = [
  { value: 'top10', label: 'Top 10%' },
  { value: 'top16', label: 'Top 16' },
  { value: 'top4', label: 'Top 4' },
  { value: 'top2', label: 'Finals' }
];

/** The page's filters, shared by All cards and Lists, owned by the page so the toolbar can hold them. */
export function createListsState() {
  const [finish, setFinish] = createSignal('all');
  const [venue, setVenue] = createSignal<Venue | 'all'>('all');
  const [rules, setRules] = createSignal<readonly CardRule[]>([]);
  /** Set a card's rule, keeping its place among the others. */
  const setRule = (key: string, card: ListCard, allow: readonly number[]) =>
    setRules(prev =>
      prev.some(r => r.key === key)
        ? prev.map(r => (r.key === key ? { ...r, allow } : r))
        : [...prev, { key, card, allow }]
    );
  const dropRule = (key: string) => setRules(prev => prev.filter(r => r.key !== key));
  const clearRules = () => setRules([]);
  const reset = () => {
    setFinish('all');
    setVenue('all');
    setRules([]);
  };
  const spec = (): FilterSpec => ({ finish: finish(), venue: venue(), rules: rules() });
  return { finish, setFinish, venue, setVenue, rules, setRule, dropRule, clearRules, reset, spec };
}
export type ListsState = ReturnType<typeof createListsState>;

/** Finish tier, and venue when both are present, for the page toolbar. */
export function ListsControls(props: { state: ListsState; bothVenues: boolean }) {
  return (
    <>
      <Show when={props.bothVenues}>
        <Segmented
          options={VENUE_OPTIONS}
          selected={props.state.venue()}
          onSelect={props.state.setVenue}
          ariaLabel='Venue'
        />
      </Show>
      <FinishControl finish={props.state.finish()} onSelect={props.state.setFinish} />
    </>
  );
}

/** Five finishes as segments; the rarer ones in a More menu that shows the pick in its place. */
function FinishControl(props: { finish: string; onSelect: (finish: string) => void }) {
  const more = () => FINISH_MORE.find(o => o.value === props.finish);
  const main = () => (FINISH_MAIN.some(o => o.value === props.finish) ? props.finish : null);
  return (
    <div class='arche-finish'>
      <Segmented options={FINISH_MAIN} selected={main()} onSelect={props.onSelect} ariaLabel='Finish' />
      <label class='arche-finish-more' classList={{ 'is-on': Boolean(more()) }}>
        <span>{more()?.label ?? 'More'}</span>
        <select
          aria-label='More finishes'
          value={more()?.value ?? ''}
          onChange={e => props.onSelect(e.currentTarget.value)}
        >
          <option value='' disabled>
            More
          </option>
          <For each={FINISH_MORE}>{o => <option value={o.value}>{o.label}</option>}</For>
        </select>
      </label>
    </div>
  );
}
