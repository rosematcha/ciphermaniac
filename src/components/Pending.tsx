import { type ParentComponent, type Resource, Show } from 'solid-js';
import { EmptyState } from './EmptyState';

interface PendingProps {
  of: Resource<unknown>;
  onRetry: () => unknown;
}

/** Holds the place of data that isn't here yet: the skeleton passed as children, or a way to ask again once the request failed. */
export const Pending: ParentComponent<PendingProps> = props => (
  <Show when={props.of.state === 'errored'} fallback={props.children}>
    <EmptyState
      title='Something went wrong'
      actions={
        <button type='button' class='btn btn-secondary' onClick={() => props.onRetry()}>
          Try again
        </button>
      }
    />
  </Show>
);
