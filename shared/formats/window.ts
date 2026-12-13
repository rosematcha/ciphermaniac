/**
 * Resolve a format's window to concrete dates.
 * @module shared/formats/window
 */

import { ENERGY_SETS, PROMO_SETS, SET_CATALOG } from '../data/canonicalPrint';
import type { FormatWindow } from './registry';

const DAY_MS = 86_400_000;
/**
 * A set turns tournament-legal on the second Friday after release, so release
 * is legality minus two weeks. Online play (Limitless's "set" buckets) starts
 * at release, which is why the window opens there.
 */
const LEGALITY_LAG_DAYS = 14;

/**
 * ISO dates the Standard release groups legal by `today` turned legal, newest
 * first. Promo and energy sets share a group's date and never open one.
 * @param today - ISO date
 */
export function legalDates(today: string): string[] {
  const dates = new Set<string>();
  for (const entry of SET_CATALOG) {
    if (entry.legalFrom && entry.legalFrom <= today && !PROMO_SETS.has(entry.code) && !ENERGY_SETS.has(entry.code)) {
      dates.add(entry.legalFrom);
    }
  }
  return [...dates].sort().reverse();
}

/**
 * Release dates of the Standard release groups legal by `today`, newest first.
 * @param today - ISO date
 */
export function releaseGroups(today: string): string[] {
  return legalDates(today).map(legalFrom =>
    new Date(Date.parse(`${legalFrom}T00:00:00Z`) - LEGALITY_LAG_DAYS * DAY_MS).toISOString()
  );
}

function startOf(window: FormatWindow, now: Date): number {
  if (window.kind === 'all' || window.kind === 'range') {
    return Date.parse(`${window.kind === 'all' ? window.since : window.start}T00:00:00Z`);
  }
  const groups = releaseGroups(now.toISOString().slice(0, 10));
  const oldest = groups[Math.min(window.kind === 'sets' ? window.count : 0, groups.length) - 1];
  if (!oldest) {
    throw new Error('No legal release groups in the set catalog');
  }
  return Date.parse(oldest);
}

/**
 * When the window closes: a range's end, otherwise the run's clock.
 * @param window - The format's window
 * @param now - The run's clock
 */
export function windowEnd(window: FormatWindow, now: Date): Date {
  return window.kind === 'range' ? new Date(`${window.end}T00:00:00Z`) : now;
}

/**
 * The window's length in whole UTC days, for `utcDayWindow`: windows end at
 * the start of the UTC day they close on, like the Standard online meta's.
 * @param window - The format's window
 * @param now - The run's clock
 */
export function windowDays(window: FormatWindow, now: Date): number {
  if (window.kind === 'days') {
    return window.days;
  }
  const end = Math.floor(windowEnd(window, now).getTime() / DAY_MS) * DAY_MS;
  return Math.max(1, Math.ceil((end - startOf(window, now)) / DAY_MS));
}
