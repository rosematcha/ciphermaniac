import { A } from '@solidjs/router';
import { onCleanup, onMount } from 'solid-js';
import { ErrorState } from '@ciphermaniac/design/components/ErrorState';

export function NotFoundPage() {
  onMount(() => {
    document.title = 'Not found | Ciphermaniac';
    // The server can't tell a made-up address from one the app has, and answers 200.
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex';
    document.head.append(robots);
    onCleanup(() => robots.remove());
  });

  return (
    <ErrorState
      code='404'
      title='Page not found'
      line="That route doesn't exist (yet). Most of the app is still being scaffolded."
    >
      <A href='/' class='btn btn-primary'>
        Back to home
      </A>
    </ErrorState>
  );
}
