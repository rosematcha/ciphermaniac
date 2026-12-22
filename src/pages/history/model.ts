/**
 * What History says about a card or deck, as text and bar heights. Pure, so the
 * wording and the list-or-chart choice are testable without a page.
 */
import { ONLINE_META_NAME, scopeSlug, tournamentDate } from '../../../shared/data/tournamentKeys';
import type { HistoryCompanion, HistoryRow, HistoryShare } from '../../../shared/data/history';
import { dateFormatter } from '../../../shared/data/dateFormat';
import type { PlayHistory } from '../../lib/data/history';
import { nameFromTournamentKey } from '../../lib/format';
import { reportName } from '../../lib/reportName';

/** Majors from which a list gives way to a chart. */
const CHART_FROM = 8;
/** The chart's scale never tops out below this share, so a rare card looks rare. */
const MIN_CHART_TOP = 2;

/** A row that opens another report. */
export interface Place {
  /** Report key. */
  key: string;
  name: string;
  line: string;
  /** The deck's slug in that report. */
  slug?: string;
  with: HistoryCompanion[];
}

export interface Major extends Place {
  year: string;
  /** The host city alone, for the short list. */
  city: string;
  when: string;
  share: string;
  /** Height of its bar, 0-1. */
  height: number;
}

export interface HistoryView {
  places: Place[];
  /** Oldest first in the chart, newest first in the short list. */
  majors: Major[];
  chart: boolean;
  /** The highest share among them. */
  upTo: string;
}

/** Under five decks a percent says less than the count. */
function shareText({ decks, pct }: HistoryShare): string {
  if (decks < 5) {
    return `${decks} ${decks === 1 ? 'deck' : 'decks'}`;
  }
  return `${pct < 1 ? '<1' : Math.round(pct)}%`;
}

function amount(share: HistoryShare, of = 'decks'): string {
  return share.decks < 5 ? shareText(share) : `${shareText(share)} of ${of}`;
}

function copiesText({ copies, always }: HistoryRow): string {
  if (!copies?.length) {
    return '';
  }
  const noun = copies.length === 1 && copies[0] === 1 ? 'copy' : 'copies';
  return `, ${copies.length === 1 && !always ? 'usually ' : ''}${copies.join(' or ')} ${noun}`;
}

function rowLine(row: HistoryRow): string {
  if (row.online) {
    const { decks } = row.online;
    const here = decks === 0 ? 'none online here' : `${shareText(row.online)} online here`;
    return `${amount(row)}, ${here}`;
  }
  const wins = row.wins ? `, won ${row.wins} ${row.wins === 1 ? 'event' : 'events'}` : '';
  return `${amount(row, row.key === ONLINE_META_NAME ? 'online decks' : 'decks')}${copiesText(row)}${wins}`;
}

function placeName(key: string): string {
  return key === ONLINE_META_NAME ? 'Standard' : reportName(key);
}

function cityOf(name: string): string {
  return name.replace(/ (Regionals|Internationals|Special Event)$/, '').replace(/^Worlds .+/, 'Worlds');
}

function listMajors({ events, entry }: PlayHistory): Major[] {
  const shares = entry.majors.map(([event, decks]) => {
    const [key, total] = events[event];
    return { key, decks, pct: (decks / total) * 100 };
  });
  const top = Math.max(MIN_CHART_TOP, ...shares.map(({ pct }) => pct));
  return shares.map(({ key, decks, pct }) => {
    const name = nameFromTournamentKey(key);
    const date = tournamentDate(key);
    const when = date ? dateFormatter({ month: 'short', year: 'numeric' }).format(date) : '';
    const share = { decks, pct };
    return {
      key,
      name,
      line: `${amount(share)}, ${when}`,
      with: [],
      year: key.slice(0, 4),
      city: cityOf(name),
      when,
      share: shareText(share),
      height: pct / top
    };
  });
}

function highest(history: PlayHistory, majors: readonly Major[]): string {
  const listed = new Set(majors.map(({ key }) => key));
  const pcts = history.entry.majors
    .map(([event, decks]) => ({ key: history.events[event][0], pct: (decks / history.events[event][1]) * 100 }))
    .filter(({ key }) => listed.has(key))
    .map(({ pct }) => pct);
  const pct = Math.max(0, ...pcts);
  return pct < 1 ? 'under 1% of decks' : `up to ${Math.round(pct)}% of decks`;
}

/** A page in another report. Standard is named too, or a new tab would open the scope last used. */
export function historyHref(path: string, key: string): string {
  return `${path}?scope=${encodeURIComponent(scopeSlug(key))}`;
}

/**
 * History as seen from one report.
 * @param history - The card's or deck's file entry, or null when it has none
 * @param current - The report on screen, which gets no row of its own
 * @returns null when there is nothing else to show
 */
export function historyView(history: PlayHistory | null | undefined, current: string): HistoryView | null {
  if (!history || history.entry.apart?.includes(current)) {
    return null;
  }
  const places = history.entry.rows
    .filter(({ key }) => key !== current)
    .map((row): Place => ({
      key: row.key,
      name: placeName(row.key),
      line: rowLine(row),
      slug: row.slug,
      with: row.with ?? []
    }));
  const all = listMajors(history);
  const chart = all.length >= CHART_FROM;
  // The chart keeps the major on screen, so its bars read as a whole.
  const majors = chart ? all : all.filter(({ key }) => key !== current).reverse();
  if (places.length === 0 && majors.length === 0) {
    return null;
  }
  return { places, majors, chart, upTo: highest(history, majors) };
}
