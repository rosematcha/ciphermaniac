import { createSignal, For, Show } from 'solid-js';
import type { ListCard } from '../../lib/data/lists';
import type { Venue } from './listsModel';
import type { CardRule, FilterSpec } from './filterModel';

const VENUE_OPTIONS: { value: FilterSpec['venue']; label: string }[] = [
  { value: 'all', label: 'Online + in person' },
  { value: 'online', label: 'Online only' },
  { value: 'live', label: 'In person only' }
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
  /** Null until one is picked, when each tab opens on its own. */
  const [venue, setVenue] = createSignal<Venue | 'all' | null>(null);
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
    setVenue(null);
    setRules([]);
  };
  const spec = (): FilterSpec => ({ finish: finish(), venue: venue() ?? 'all', rules: rules() });
  return { finish, setFinish, venue, setVenue, rules, setRule, dropRule, clearRules, reset, spec };
}
export type ListsState = ReturnType<typeof createListsState>;

export interface VenueMenu {
  /** The venue on screen, and the one the tab opens on. */
  value: FilterSpec['venue'];
  home: FilterSpec['venue'];
  /** The majors In person counts beside the online scope; null on a scope without them. */
  majors: readonly string[] | null;
}

/** "2026-12-04, Regional Championship Las Vegas" as "Las Vegas". */
const cityOf = (key: string): string => key.slice(12).replace(/^.*(Championships?|Event) /, '');

/** Finish tier, and venue when there are two, for the page toolbar. */
export function ListsControls(props: { state: ListsState; venue: VenueMenu | null; onFinishMenu: () => void }) {
  return (
    <>
      <Show when={props.venue}>
        {menu => (
          <FilterSelect
            label='Venue'
            options={VENUE_OPTIONS}
            value={menu().value}
            home={menu().home}
            title={menu().value === 'online' ? undefined : menu().majors?.map(cityOf).join(', ')}
            onSelect={props.state.setVenue}
          />
        )}
      </Show>
      <FilterSelect
        label='Finish'
        options={FINISH_OPTIONS}
        value={props.state.finish()}
        home='all'
        onSelect={props.state.setFinish}
        onOpen={props.onFinishMenu}
      />
    </>
  );
}

/** A native menu, marked on away from its home option. */
function FilterSelect<T extends string>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  home: T;
  title?: string;
  onSelect: (value: T) => void;
  onOpen?: () => void;
}) {
  const pick = (index: number) => {
    const option = props.options[index];
    if (option) {
      props.onSelect(option.value);
    }
  };
  return (
    <select
      class='select'
      classList={{ 'is-on': props.value !== props.home }}
      aria-label={props.label}
      title={props.title}
      value={props.value}
      onFocus={() => props.onOpen?.()}
      onChange={e => pick(e.currentTarget.selectedIndex)}
    >
      <For each={props.options}>{o => <option value={o.value}>{o.label}</option>}</For>
    </select>
  );
}
