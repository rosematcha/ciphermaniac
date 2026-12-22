import type { Venue } from '../pages/archetypePage/listsModel';
import { For, Show } from 'solid-js';
import { EmptyState } from './EmptyState';

const VENUES: { venue: Venue; word: string }[] = [
  { venue: 'online', word: 'online' },
  { venue: 'live', word: 'in-person' }
];

interface VenueMissingProps {
  /** The venues that didn't load. */
  missing: readonly Venue[];
  onShow: (venue: Venue) => void;
  onRetry: () => void;
}

/**
 * Stands in for figures whose online or in-person half didn't load, so the
 * other half never passes for both, and offers the half that did.
 */
export function VenueMissing(props: VenueMissingProps) {
  const lost = () => VENUES.filter(v => props.missing.includes(v.venue));
  const kept = () => VENUES.filter(v => !props.missing.includes(v.venue));
  return (
    <EmptyState
      title={`The ${lost()
        .map(v => v.word)
        .join(' and ')} results didn't load.`}
      actions={
        <>
          <Show when={lost().length === 1}>
            <For each={kept()}>
              {v => (
                <button type='button' class='btn btn-secondary' onClick={() => props.onShow(v.venue)}>
                  Show {v.venue === 'live' ? 'in person' : 'online'}
                </button>
              )}
            </For>
          </Show>
          <button type='button' class='btn btn-secondary' onClick={() => props.onRetry()}>
            Try again
          </button>
        </>
      }
    />
  );
}
