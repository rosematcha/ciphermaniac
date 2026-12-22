import { For, type JSX, onMount, Show } from 'solid-js';
import { A } from '@solidjs/router';
import { Section } from '../components/Section';
import { type Tool, TOOL_GROUPS } from '../lib/sitePages';
import '../styles/pages/tools.css';

/** The leading tools' pictures, by address. */
const ART: Record<string, () => JSX.Element> = {
  '/tools/tier-list': () => (
    <svg viewBox='-17 0 100 80'>
      <rect x='8' y='14' width='16' height='16' rx='2' fill='currentColor' opacity='0.5' />
      <rect x='28' y='14' width='13' height='16' rx='2' fill='currentColor' opacity='0.28' />
      <rect x='44' y='14' width='13' height='16' rx='2' fill='currentColor' opacity='0.28' />
      <rect x='8' y='33' width='16' height='16' rx='2' fill='currentColor' opacity='0.38' />
      <rect x='28' y='33' width='13' height='16' rx='2' fill='currentColor' opacity='0.2' />
      <rect x='8' y='52' width='16' height='16' rx='2' fill='currentColor' opacity='0.24' />
      <rect x='28' y='52' width='13' height='16' rx='2' fill='currentColor' opacity='0.14' />
      <rect x='44' y='52' width='13' height='16' rx='2' fill='currentColor' opacity='0.14' />
    </svg>
  ),
  '/tools/event-locator': () => (
    <svg viewBox='0 0 100 80'>
      <rect
        x='8'
        y='14'
        width='84'
        height='52'
        rx='2'
        fill='none'
        stroke='currentColor'
        stroke-width='2'
        opacity='0.45'
      />
      <path d='M8 46h84M40 14v52' fill='none' stroke='currentColor' stroke-width='2' opacity='0.18' />
      <circle cx='26' cy='32' r='5' fill='currentColor' opacity='0.3' />
      <circle cx='82' cy='56' r='5' fill='currentColor' opacity='0.3' />
      <path d='M58 40c0-6 4-10 9-10s9 4 9 10c0 7-9 14-9 14s-9-7-9-14z' fill='currentColor' opacity='0.55' />
    </svg>
  ),
  '/tools/pack-ev': () => (
    <svg viewBox='0 0 100 80'>
      <rect
        x='18'
        y='14'
        width='28'
        height='40'
        rx='2'
        fill='currentColor'
        opacity='0.18'
        transform='rotate(-12 32 34)'
      />
      <rect x='36' y='12' width='28' height='40' rx='2' fill='currentColor' opacity='0.3' />
      <rect
        x='54'
        y='14'
        width='28'
        height='40'
        rx='2'
        fill='currentColor'
        opacity='0.5'
        transform='rotate(12 68 34)'
      />
      <rect x='20' y='62' width='60' height='4' fill='currentColor' opacity='0.4' />
    </svg>
  )
};

function ToolLink(props: { tool: Tool; lead?: boolean }) {
  return (
    <A class='tool' classList={{ 'tool-lead': props.lead }} href={props.tool.href}>
      <Show when={props.lead}>
        <span class='tool-pic' aria-hidden='true'>
          {ART[props.tool.href]?.()}
        </span>
      </Show>
      <span class='tool-text'>
        <span class='tool-name'>{props.tool.name}</span>
        <span class='tool-desc'>{props.tool.desc}</span>
      </span>
    </A>
  );
}

export function ToolsPage() {
  onMount(() => {
    document.title = 'Pokémon TCG tools | Ciphermaniac';
  });

  return (
    <>
      <section class='hero'>
        <h1>Tools</h1>
      </section>
      <div class='tools-groups'>
        <For each={TOOL_GROUPS}>
          {group => (
            <Section title={group.name}>
              <div class='tools-group'>
                <ToolLink tool={group.tools[0]} lead />
                <div class='tools-rest'>
                  <For each={group.tools.slice(1)}>{tool => <ToolLink tool={tool} />}</For>
                </div>
              </div>
            </Section>
          )}
        </For>
      </div>
    </>
  );
}
