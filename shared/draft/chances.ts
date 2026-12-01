/**
 * How the house prices a featured player: their chance of day 2, of the top
 * 128 and of the cut of 13, from their season record before the event and from
 * their points once it starts. Their skill is unknown, so the house weighs a spread of guesses
 * (the field's spread of skill, fit to the players index) by how well each
 * explains the record: how often they made day 2, and how often a day 2 became
 * a top cut, which the house reads as making the cut of 13 (the index counts
 * top cuts, most of them of 16, and has no top 128 finishes, so the top 128
 * comes from the same guesses with no record of its own). A short record
 * barely moves the guess off the field, so a player with two events is priced
 * much like anyone.
 *
 * Swiss pairs players on the same points, so a strong player's later rounds
 * are against strong players. The house models the field round by round: for
 * each guess, how its players spread over points, and so who sits on each
 * points total and what a game against them is worth. The model depends on the
 * event's size and rounds (see ./event), so it is built once per structure.
 * @module shared/draft/chances
 */

import type { Structure } from './event';

/** What the house reads of a player's record before the event: events played, day 2s and top cuts, as the players index counts them. */
export interface Season {
  events: number;
  day2s: number;
  topCuts: number;
}

/** Where a player stands in the event: points, and Swiss rounds with results in. */
export interface Standing {
  points: number;
  played: number;
}

export interface Chances {
  day2: number;
  t128: number;
  cut: number;
}

/** How far apart players are: strength is e to a normal draw with this spread, fit to the players index. */
export const SKILL_SPREAD = 0.45;
export const TIE_RATE = 0.04;
/** The seats each finish holds: the top 128, and the cut of 13 (3 byes, then 4 to 8 play 9 to 13). */
const SEATS = { t128: 128, cut: 13 };
const START: Standing = { points: 0, played: 0 };

/** Guesses at a player's skill on the field's normal spread, and how common each is. */
const GUESSES = Array.from({ length: 17 }, (_, i) => (i - 8) * 0.375).map(z => ({ z, weight: Math.exp((-z * z) / 2) }));

/** The chance a player of skill `z` wins a decided game against one of skill `zo`. */
const beats = (z: number, zo: number) => 1 / (1 + Math.exp(-SKILL_SPREAD * (z - zo)));

/** One round on: a points distribution, at each points total's chance of winning a decided game. */
function playRound(dist: readonly number[], winAt: readonly number[]): number[] {
  const next = Array<number>(dist.length + 3).fill(0);
  dist.forEach((p, pts) => {
    const win = winAt[pts] ?? 0.5;
    next[pts] += p * (1 - TIE_RATE) * (1 - win);
    next[pts + 1] += p * TIE_RATE;
    next[pts + 3] += p * (1 - TIE_RATE) * win;
  });
  return next;
}

/** Day 1 over: only players on the day 2 line play on. */
const cutAt = (dist: readonly number[], line: number) => dist.map((p, pts) => (pts >= line ? p : 0));

/** `BEATS[g][o]`: guess g's chance against guess o, worked out once. */
const BEATS = GUESSES.map(g => GUESSES.map(o => beats(g.z, o.z)));

/**
 * Each guess's chance of winning at every points total, against the field's
 * players on that total. Who is on each total is worked out once for every
 * guess, which keeps building a model to about a millisecond.
 */
function winsAgainst(field: readonly number[][]): number[][] {
  const longest = Math.max(...field.map(d => d.length));
  const on = Array.from({ length: longest }, (_, pts) => GUESSES.map((o, j) => o.weight * (field[j][pts] ?? 0)));
  const totals = on.map(row => row.reduce((sum, n) => sum + n, 0));
  return GUESSES.map((g, i) =>
    on.map((row, pts) =>
      totals[pts] > 0 ? row.reduce((sum, n, j) => sum + n * BEATS[i][j], 0) / totals[pts] : beats(g.z, 0)
    )
  );
}

interface Model {
  structure: Structure;
  /** `spread[r][g]`: how guess g's players spread over points after r rounds. */
  spread: number[][][];
  /** `wins[r][g]`: their chance at each total in round r + 1. */
  wins: number[][][];
  /** The chance a final points total finishes in the top 128, and in the cut. */
  places: { t128: number[]; cut: number[] };
  opening: { day2: number; convert: number }[];
  worked: Map<string, Chances>;
}

/** The chance a final points total finishes in the top `seats`: the seats left after everyone the field puts above it. */
function cutChances(finals: readonly number[][], field: number, seats: number): number[] {
  const total = GUESSES.reduce((sum, g) => sum + g.weight, 0);
  const at = finals[0].map((_, pts) =>
    GUESSES.reduce((sum, g, j) => sum + (g.weight * field * (finals[j][pts] ?? 0)) / total, 0)
  );
  return at.map((n, pts) => {
    const above = at.slice(pts + 1).reduce((sum, m) => sum + m, 0);
    return n > 0 ? Math.min(1, Math.max(0, (seats - above) / n)) : 0;
  });
}

function buildModel(structure: Structure): Model {
  const spread: number[][][] = [GUESSES.map(() => [1])];
  const wins: number[][][] = [];
  for (let r = 0; r < structure.swiss; r += 1) {
    const now = r === structure.day1 ? spread[r].map(d => cutAt(d, structure.line)) : spread[r];
    wins.push(winsAgainst(now));
    spread.push(now.map((d, g) => playRound(d, wins[r][g])));
  }
  const model: Model = {
    structure,
    spread,
    wins,
    places: {
      t128: cutChances(spread[structure.swiss], structure.field, SEATS.t128),
      cut: cutChances(spread[structure.swiss], structure.field, SEATS.cut)
    },
    opening: [],
    worked: new Map()
  };
  model.opening = GUESSES.map((_, g) => {
    const open = chancesAt(model, g, START);
    return { day2: open.day2, convert: open.cut / open.day2 };
  });
  return model;
}

/** A guess's chances of day 2, the top 128 and the cut from where a player stands. */
function workOut(model: Model, g: number, now: Standing): Chances {
  const { day1, line, swiss } = model.structure;
  let dist: number[] = Array.from({ length: now.points + 1 }, (_, i) => (i === now.points ? 1 : 0));
  let day2 = now.played >= day1 ? Number(now.points >= line) : 0;
  for (let r = now.played; r < swiss; r += 1) {
    if (r === day1) {
      dist = cutAt(dist, line);
      day2 = dist.reduce((sum, p) => sum + p, 0);
    }
    dist = playRound(dist, model.wins[r][g]);
  }
  const reach = (chances: readonly number[]) => dist.reduce((sum, p, pts) => sum + p * (chances[pts] ?? 0), 0);
  return { day2, t128: reach(model.places.t128), cut: reach(model.places.cut) };
}

/** The same, kept: every player shares the few hundred places a guess can stand. */
function chancesAt(model: Model, g: number, now: Standing): Chances {
  const key = `${g}:${now.played}:${now.points}`;
  const known = model.worked.get(key);
  if (known) {
    return known;
  }
  const made = workOut(model, g, now);
  model.worked.set(key, made);
  return made;
}

let built: Model | null = null;

/** The model for an event of this structure; the last one is kept, since a request or a page prices one event. */
function modelFor(structure: Structure): Model {
  const same =
    built?.structure.field === structure.field &&
    built.structure.day1 === structure.day1 &&
    built.structure.line === structure.line &&
    built.structure.swiss === structure.swiss;
  if (!same || !built) {
    built = buildModel(structure);
  }
  return built;
}

/** A binomial record's log likelihood, without the constant. */
const fit = (chance: number, hits: number, misses: number) => hits * Math.log(chance) + misses * Math.log(1 - chance);

/** How much each guess is worth, given the season and where the player stands now. */
export function weigh(season: Season, now: Standing, structure: Structure): number[] {
  const model = modelFor(structure);
  const logs = GUESSES.map(
    (g, i) =>
      Math.log(g.weight * (model.spread[Math.min(now.played, structure.swiss)][i][now.points] ?? 0)) +
      fit(model.opening[i].day2, season.day2s, season.events - season.day2s) +
      fit(model.opening[i].convert, season.topCuts, season.day2s - season.topCuts)
  );
  const top = Math.max(...logs);
  // A standing the model can't reach (an event that runs longer than its estimate) says nothing; the record still does.
  if (!Number.isFinite(top)) {
    return now === START ? GUESSES.map(() => 1 / GUESSES.length) : weigh(season, START, structure);
  }
  const raw = logs.map(l => Math.exp(l - top));
  const total = raw.reduce((sum, w) => sum + w, 0);
  return raw.map(w => w / total);
}

/** A player's chances of day 2, the top 128 and the cut, from their season and where they stand now. */
export function chancesOf(season: Season, structure: Structure, now: Standing = START): Chances {
  const model = modelFor(structure);
  const weights = weigh(season, now, structure);
  return GUESSES.reduce(
    (sum, _, g) => {
      const at = chancesAt(model, g, now);
      const w = weights[g];
      return { day2: sum.day2 + w * at.day2, t128: sum.t128 + w * at.t128, cut: sum.cut + w * at.cut };
    },
    { day2: 0, t128: 0, cut: 0 }
  );
}

/** The chance one player wins a decided game against another, from how much each one's guesses are worth. */
export function winChance(a: readonly number[], b: readonly number[]): number {
  return GUESSES.reduce((sum, _, i) => sum + a[i] * GUESSES.reduce((at, __, j) => at + b[j] * BEATS[i][j], 0), 0);
}
