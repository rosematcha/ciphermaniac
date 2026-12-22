import { For, type JSX, Show } from 'solid-js';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { CardImage } from '../../components/CardImage';
import { deckIcons } from '../../lib/deckIcons';
import type { HistoryCompanion } from '../../../shared/data/history';
import { MajorsChart } from './MajorsChart';
import type { HistoryView, Major, Place } from './model';
import { PlaceTitle } from './PlaceTitle';
import '../../styles/pages/history.css';

export interface HistoryProps {
  view: HistoryView;
  /** Where a row leads: the same card or deck in its report. */
  href: (place: Place) => string;
  onGo: (key: string, href: string) => void;
  /** The row Back has returned to. */
  left: string | null;
}

/** Everything that plays a card or deck besides the report on screen; each row opens its report. */
export function History(props: HistoryProps) {
  const link = (place: Place, body: JSX.Element, className?: string) => (
    <PlaceLink place={place} href={props.href(place)} onGo={props.onGo} class={className}>
      {body}
    </PlaceLink>
  );
  return (
    <div class='hx-list'>
      <For each={props.view.places}>{place => link(place, <PlaceBody place={place} />, 'hx-place')}</For>
      <Show
        when={props.view.chart}
        fallback={
          <Show
            when={props.view.majors.length > 1}
            fallback={
              <For each={props.view.majors}>{major => link(major, <PlaceBody place={major} />, 'hx-place')}</For>
            }
          >
            <div class='hx-place'>
              <PlaceTitle name='Majors' line={props.view.upTo} />
              <div class='hx-few'>
                <For each={props.view.majors}>{major => link(major, <ShortMajor major={major} />)}</For>
              </div>
            </div>
          </Show>
        }
      >
        <MajorsChart majors={props.view.majors} upTo={props.view.upTo} left={props.left} link={link} />
      </Show>
    </div>
  );
}

/** A plain click stays on the page and lands on the answer; any other is the browser's. */
function PlaceLink(props: {
  place: Place;
  href: string;
  onGo: HistoryProps['onGo'];
  class?: string;
  children: JSX.Element;
}) {
  const choose = (event: MouseEvent) => {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      props.onGo(props.place.key, props.href);
    }
  };
  return (
    <a class={props.class} href={props.href} data-history-row={props.place.key} onClick={choose}>
      {props.children}
    </a>
  );
}

function PlaceBody(props: { place: Place }) {
  return (
    <>
      <PlaceTitle name={props.place.name} line={props.place.line} />
      <Show when={props.place.with.length > 0}>
        <span class='hx-with'>
          <For each={props.place.with}>{companion => <Companion companion={companion} />}</For>
        </span>
      </Show>
    </>
  );
}

function Companion(props: { companion: HistoryCompanion }) {
  return (
    <span>
      <Show
        when={props.companion.set}
        fallback={
          <ArchetypeIcons slugs={deckIcons({ label: props.companion.name, icons: props.companion.icons })} size={22} />
        }
      >
        {set => (
          <span class='hx-art'>
            <CardImage set={set()} number={props.companion.number!} size='xs' alt='' />
          </span>
        )}
      </Show>
      {props.companion.name}
    </span>
  );
}

function ShortMajor(props: { major: Major }) {
  return (
    <>
      {props.major.city}
      <span>{props.major.when}</span>
      <span>{props.major.share}</span>
    </>
  );
}
