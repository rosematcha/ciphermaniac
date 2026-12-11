import { createSignal, For, Show } from 'solid-js';
import type { ListCard } from '../../lib/data/lists';
import type { Venue } from './listsModel';
import type { CardRule, FilterSpec } from './filterModel';

const VENUE_OPTIONS: { value: FilterSpec['venue']; label: string }[] = [
  { value: 'all', label: 'All events' },
  { value: 'live', label: 'In person' },
  { value: 'online', label: 'Online' }
];

const FINISH_OPTIONS = [
  { value: 'all', label: 'All finishes' },
  { value: 'top50', label: 'Top 50%' },
  { value: 'top25', label: 'Top 25%' },
  { value: 'top10', label: 'Top 10%' },
  { value: 'top16', label: 'Top 16' },
  { value: 'top8', label: 'Top 8' },
  { value: 'top4', label: 'Top 4' },
  { value: 'top2', label: 'Finals' },
  { value: 'winner', label: 'Winners' }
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
        <FilterSelect
          label='Venue'
          options={VENUE_OPTIONS}
          value={props.state.venue()}
          onSelect={props.state.setVenue}
        />
      </Show>
      <FilterSelect
        label='Finish'
        options={FINISH_OPTIONS}
        value={props.state.finish()}
        onSelect={props.state.setFinish}
      />
    </>
  );
}

/** A native menu whose first option is the unfiltered "all"; any other pick marks it on. */
function FilterSelect<T extends string>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onSelect: (value: T) => void;
}) {
  const pick = (index: number) => {
    const option = props.options[index];
    if (option) {
      props.onSelect(option.value);
    }
  };
  return (
    <select
      class='arche-filter-select'
      classList={{ 'is-on': props.value !== 'all' }}
      aria-label={props.label}
      value={props.value}
      onChange={e => pick(e.currentTarget.selectedIndex)}
    >
      <For each={props.options}>{o => <option value={o.value}>{o.label}</option>}</For>
    </select>
  );
}
