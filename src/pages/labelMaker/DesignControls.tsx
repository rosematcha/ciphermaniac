import { Show } from 'solid-js';
import type { SetStoreFunction } from 'solid-js/store';
import { Segmented } from '@ciphermaniac/design/components/Segmented';
import { PokemonPicker } from '../../components/PokemonPicker';
import type { LabelConfig } from '../../lib/labelmaker/types';

const LAYOUT_OPTIONS = [
  { value: 'keepsake' as const, label: 'Keepsake' },
  { value: 'ticket' as const, label: 'Ticket' }
];
const THIRD_ROW_OPTIONS = [
  { value: 'none' as const, label: 'None' },
  { value: 'text' as const, label: 'Text' },
  { value: 'stars' as const, label: 'Stars' }
];
const STUB_OPTIONS = [
  { value: 'stars' as const, label: 'Stars' },
  { value: 'progress' as const, label: 'Build meter' },
  { value: 'count' as const, label: 'Big count' },
  { value: 'qr' as const, label: 'QR code' }
];
const SPRITE_SIDE_OPTIONS = [
  { value: 'left' as const, label: 'Left' },
  { value: 'right' as const, label: 'Right' }
];
const DUO_SIZING_OPTIONS = [
  { value: 'primary-larger' as const, label: 'Main larger' },
  { value: 'equal' as const, label: 'Equal' }
];
const SUBTITLE_STYLE_OPTIONS = [
  { value: 'italic' as const, label: 'Italic' },
  { value: 'regular' as const, label: 'Regular' },
  { value: 'caps' as const, label: 'Caps' }
];

interface GroupProps {
  config: LabelConfig;
  setConfig: SetStoreFunction<LabelConfig>;
}

export function PokemonGroup(props: GroupProps) {
  return (
    <section class='lm-group' aria-label='Pokémon'>
      <PokemonPicker
        id='primary'
        label='Main'
        value={props.config.pokemon1}
        clearable
        onChange={v => {
          // Clearing the first slot promotes the second, so there's never a
          // hole with an icon sitting in the wrong position.
          if (!v && props.config.pokemon2) {
            props.setConfig({ pokemon1: props.config.pokemon2, pokemon2: null });
          } else {
            props.setConfig('pokemon1', v);
          }
        }}
      />
      <Show when={props.config.pokemon1}>
        <PokemonPicker
          id='secondary'
          label='Partner'
          value={props.config.pokemon2}
          clearable
          onChange={v => props.setConfig('pokemon2', v)}
        />
      </Show>
      <Show when={props.config.pokemon2}>
        <div class='lm-field'>
          <span class='lm-field-label'>Sizing</span>
          <Segmented
            ariaLabel='Icon sizes'
            options={DUO_SIZING_OPTIONS}
            selected={props.config.duoSizing}
            onSelect={v => props.setConfig('duoSizing', v)}
          />
        </div>
        <label class='lm-check'>
          <input
            type='checkbox'
            checked={props.config.titleBreak}
            onChange={e => props.setConfig('titleBreak', e.currentTarget.checked)}
          />
          Line break between names
        </label>
      </Show>
      <div class='lm-field'>
        <span class='lm-field-label'>Icon side</span>
        <Segmented
          ariaLabel='Icon side'
          options={SPRITE_SIDE_OPTIONS}
          selected={props.config.spriteSide}
          onSelect={v => props.setConfig('spriteSide', v)}
        />
      </div>
    </section>
  );
}

export function TextGroup(props: GroupProps & { title: string; onTitleInput: (value: string) => void }) {
  return (
    <section class='lm-group' aria-label='Text'>
      <div class='lm-field'>
        <label for='lm-title'>Title</label>
        <input
          id='lm-title'
          type='text'
          placeholder='Deck title'
          value={props.title}
          onInput={e => props.onTitleInput(e.currentTarget.value)}
        />
        <span class='lm-field-hint'>Type /n for a line break</span>
      </div>
      <div class='lm-field'>
        <label for='lm-subtitle'>Subtitle</label>
        <input
          id='lm-subtitle'
          type='text'
          placeholder='Deck subtitle'
          value={props.config.subtitle}
          onInput={e => props.setConfig('subtitle', e.currentTarget.value)}
        />
      </div>
      <div class='lm-field'>
        <span class='lm-field-label'>Style</span>
        <Segmented
          ariaLabel='Subtitle style'
          options={SUBTITLE_STYLE_OPTIONS}
          selected={props.config.subtitleStyle}
          onSelect={v => props.setConfig('subtitleStyle', v)}
        />
      </div>
      <div class='lm-field'>
        <span class='lm-field-label'>Shape</span>
        <Segmented
          ariaLabel='Label layout'
          options={LAYOUT_OPTIONS}
          selected={props.config.layout}
          onSelect={v => props.setConfig('layout', v)}
        />
      </div>
    </section>
  );
}

/** What fills the label's spare room: the keepsake's third row, or the ticket's stub. */
export function DetailsGroup(props: GroupProps) {
  const showStars = () =>
    (props.config.layout === 'keepsake' && props.config.thirdRow === 'stars') ||
    (props.config.layout === 'ticket' && props.config.stubContent === 'stars');
  // Progress is a ticket-stub idea only; the keepsake third row dropped it.
  const stub = (content: LabelConfig['stubContent']) =>
    props.config.layout === 'ticket' && props.config.stubContent === content;
  const showProgress = () => stub('progress') || stub('count');
  return (
    <section class='lm-group' aria-label='Details'>
      <Show
        when={props.config.layout === 'keepsake'}
        fallback={
          <div class='lm-field'>
            <span class='lm-field-label'>Stub content</span>
            <Segmented
              ariaLabel='Stub content'
              options={STUB_OPTIONS}
              selected={props.config.stubContent}
              onSelect={v => props.setConfig('stubContent', v)}
            />
          </div>
        }
      >
        <div class='lm-field'>
          <span class='lm-field-label'>Third row</span>
          <Segmented
            ariaLabel='Third row'
            options={THIRD_ROW_OPTIONS}
            selected={props.config.thirdRow}
            onSelect={v => props.setConfig('thirdRow', v)}
          />
        </div>
      </Show>

      <Show when={showStars()}>
        <div class='lm-field'>
          <label for='lm-stars'>
            Stars: {props.config.stars} of {props.config.starsMax}
          </label>
          <input
            id='lm-stars'
            type='range'
            min={0}
            max={props.config.starsMax}
            value={props.config.stars}
            onInput={e => props.setConfig('stars', Number(e.currentTarget.value))}
          />
        </div>
      </Show>

      <Show when={showProgress()}>
        <div class='lm-field'>
          <span class='lm-field-label'>Progress</span>
          <div class='lm-pair'>
            <input
              type='number'
              min={0}
              aria-label='Cards built'
              value={props.config.progressCurrent}
              onInput={e => props.setConfig('progressCurrent', Number(e.currentTarget.value))}
            />
            <span aria-hidden='true'>/</span>
            <input
              type='number'
              min={1}
              aria-label='Cards total'
              value={props.config.progressTotal}
              onInput={e => props.setConfig('progressTotal', Number(e.currentTarget.value))}
            />
          </div>
        </div>
      </Show>

      <Show when={props.config.layout === 'keepsake' && props.config.thirdRow === 'text'}>
        <div class='lm-field'>
          <label for='lm-extra'>Extra text</label>
          <input
            id='lm-extra'
            type='text'
            value={props.config.extraText}
            onInput={e => props.setConfig('extraText', e.currentTarget.value)}
          />
        </div>
      </Show>

      <Show when={stub('stars')}>
        <div class='lm-field'>
          <label for='lm-stub-label'>Stub label</label>
          <input
            id='lm-stub-label'
            type='text'
            value={props.config.stubLabel}
            onInput={e => props.setConfig('stubLabel', e.currentTarget.value)}
          />
        </div>
      </Show>

      <Show when={stub('qr')}>
        <div class='lm-field'>
          <label for='lm-list-url'>Decklist link</label>
          <input
            id='lm-list-url'
            type='text'
            inputmode='url'
            autocomplete='off'
            value={props.config.listUrl}
            onInput={e => props.setConfig('listUrl', e.currentTarget.value)}
          />
        </div>
      </Show>

      <Show when={showStars()}>
        <div class='lm-field'>
          <label for='lm-format'>Format (optional)</label>
          <input
            id='lm-format'
            type='text'
            value={props.config.formatText}
            onInput={e => props.setConfig('formatText', e.currentTarget.value)}
          />
        </div>
      </Show>
    </section>
  );
}
