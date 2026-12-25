import { fetchMeta, majorTournaments, tournamentDate } from '../../lib/data';

const DAY_MS = 24 * 60 * 60 * 1000;
const LATEST_EVENT_WINDOW_DAYS = 14;
// Majors whose dates fall within this many days of each other count as the
// same "weekend cluster" — covers back-to-back Sat/Sun events in different
// regions (e.g. Utrecht + Campinas on the same weekend).
const LATEST_EVENT_CLUSTER_DAYS = 3;

/**
 * Majors that finished within the callout's window, newest-first eligible set.
 *
 * Split out of `latestMajor` so the page can answer "will there be a callout?"
 * from the tournaments list alone, without waiting on the size comparison that
 * picks WHICH one. That answer is what gates the reserved slot: reserving on a
 * maybe and then collapsing costs exactly as much as not reserving at all.
 */
export function majorsInWindow(list: string[] | undefined): { t: string; date: Date }[] {
  if (!list) {
    return [];
  }
  const now = Date.now();
  return majorTournaments(list)
    .map(t => ({ t, date: tournamentDate(t) }))
    .filter(
      (x): x is { t: string; date: Date } =>
        x.date !== null && now - x.date.getTime() <= LATEST_EVENT_WINDOW_DAYS * DAY_MS && x.date.getTime() <= now
    );
}

/**
 * The headline major for the callout, or null. Within the most recent weekend
 * cluster it is the one with the most players, so a smaller late-ID event never
 * hides a larger one: Campinas (1,725) shouldn't outrank Utrecht (2,150).
 */
export async function latestMajor(list: string[]): Promise<string | null> {
  const inWindow = majorsInWindow(list);
  const mostRecentMs = Math.max(...inWindow.map(x => x.date.getTime()));
  const cluster = inWindow.filter(x => mostRecentMs - x.date.getTime() <= LATEST_EVENT_CLUSTER_DAYS * DAY_MS);
  if (cluster.length < 2) {
    return cluster[0]?.t ?? null;
  }
  const withCounts = await Promise.all(
    cluster.map(async ({ t, date }) => {
      const players = await fetchMeta(t).then(
        meta => meta.playerCount,
        () => 0
      );
      return { t, players, date };
    })
  );
  withCounts.sort((a, b) => b.players - a.players || b.date.getTime() - a.date.getTime());
  return withCounts[0].t;
}
