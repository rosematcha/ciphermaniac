import { type Accessor, createSignal, onCleanup } from 'solid-js';

/** Whether a media query matches, kept up to date while the calling component is mounted. */
export function createMediaQuery(query: string): Accessor<boolean> {
  const media = matchMedia(query);
  const [matches, setMatches] = createSignal(media.matches);
  const update = () => setMatches(media.matches);
  media.addEventListener('change', update);
  onCleanup(() => media.removeEventListener('change', update));
  return matches;
}
