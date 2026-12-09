import { For, Show } from 'solid-js';
import { A } from '@solidjs/router';
import { getArchetypeIconMap, resolveArchetypeIcons, type WeeklyMover, type WeeklyReport } from '../../lib/data';
import { Section } from '../../components/Section';
import { ArchetypeIcons } from '../../components/ArchetypeIcon';
import { TrendTile } from '../trendsPage/TrendTile';
import '../../styles/pages/home.css';

const MOVERS_EACH = 4;

function MoverTile(props: { mover: WeeklyMover }) {
  const driver = () => props.mover.drivers[0];
  return (
    <TrendTile
      name={props.mover.name}
      set={props.mover.set}
      number={props.mover.number}
      delta={props.mover.delta}
      level={props.mover.share}
      meta={
        <Show when={driver()}>
          {d => (
            <>
              <ArchetypeIcons
                slugs={resolveArchetypeIcons({ name: d().base, label: d().displayName }, getArchetypeIconMap())}
                size={14}
              />
              <span class='trends-driver'>{d().displayName}</span>
            </>
          )}
        </Show>
      }
    />
  );
}

/** This week's four biggest risers and fallers in online lists, as card tiles. */
export function CardMovers(props: { weekly: WeeklyReport }) {
  return (
    <Section title='Card movers this week' right={<A href='/trends'>Trends →</A>}>
      <div class='trends-two home-movers'>
        <div>
          <h3 class='trends-dir'>Rising</h3>
          <div class='trends-tiles'>
            <For each={props.weekly.movers.rising.slice(0, MOVERS_EACH)}>{m => <MoverTile mover={m} />}</For>
          </div>
        </div>
        <div>
          <h3 class='trends-dir'>Falling</h3>
          <div class='trends-tiles'>
            <For each={props.weekly.movers.falling.slice(0, MOVERS_EACH)}>{m => <MoverTile mover={m} />}</For>
          </div>
        </div>
      </div>
    </Section>
  );
}
