import { A } from '@solidjs/router';
import type { ArchetypeIndexEntry } from '../types';
import { Trend, type TrendDirection } from './Trend';
import { CardStack } from './CardImage';
import { formatPercent } from '../lib/format';
import { prefetchArchetypePage } from '../lib/prefetch';
import '../styles/pages/archetype.css';

interface ArchetypeCardProps {
  entry: ArchetypeIndexEntry;
  /** Online-meta entry for the same archetype, used as an image fallback when
   * the event entry ships without thumbnails/signature cards. */
  online?: ArchetypeIndexEntry;
  rank?: number;
  trend?: { direction: TrendDirection; delta?: string };
  /** Eager-load the thumbnail images (above-the-fold tiles). */
  eagerImage?: boolean;
}

/** Placeholder built from the card's own classes, so its height matches at every width. */
export function ArchetypeCardSkeleton() {
  return (
    <div class='arche arche-skeleton' aria-hidden='true'>
      <div class='arche-thumb' />
      {/* The real classes wrap each bar so the placeholder inherits the type
          metrics that set each row's height — `.arche-share` is 22px type and
          drives the stats row on its own. */}
      <div class='arche-name'>
        <span class='skeleton skeleton-block' style={{ width: '70%', height: '0.8em' }} />
      </div>
      <div class='arche-stats'>
        <span class='arche-share'>
          <span class='skeleton skeleton-block' style={{ width: '52px', height: '0.7em' }} />
        </span>
        <span class='arche-decks'>
          <span class='skeleton skeleton-block' style={{ width: '64px', height: '0.9em' }} />
        </span>
      </div>
    </div>
  );
}

export function ArchetypeCard(props: ArchetypeCardProps) {
  const thumbnails = (): string[] =>
    props.entry.thumbnails?.length ? props.entry.thumbnails : (props.online?.thumbnails ?? []);

  const share = () => formatPercent(props.entry.percent);

  const decks = () => props.entry.deckCount?.toLocaleString();

  return (
    <A
      class='arche'
      href={`/archetypes/${encodeURIComponent(props.entry.name)}`}
      onMouseEnter={prefetchArchetypePage}
      onFocus={prefetchArchetypePage}
    >
      <div class='arche-thumb' aria-hidden='true'>
        {/* Slot widths, measured: 43-45px to a 400px viewport, under 48px to 640px, at most 90px
            beyond. The first band keeps 3x phones under XS's 136 pixels; 48px would ask for SM. */}
        <CardStack
          thumbnails={thumbnails()}
          sizes='(max-width: 400px) 45px, (max-width: 640px) 48px, 92px'
          lazy={!props.eagerImage}
        />
      </div>
      <div class='arche-name'>{props.entry.label || props.entry.name}</div>
      <div class='arche-stats'>
        <span class='arche-share'>{share()}</span>
        {decks() ? <span class='arche-decks'>{decks()} decks</span> : null}
        {props.trend ? <Trend direction={props.trend.direction} delta={props.trend.delta} /> : null}
      </div>
    </A>
  );
}
