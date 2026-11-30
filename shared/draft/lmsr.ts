/**
 * The logarithmic market scoring rule: the market maker behind every Picks
 * market. A share pays 100 points if its outcome happens. Each market keeps
 * `q`, the shares sold per outcome, and a liquidity number `b` in shares; the
 * cost function is `C(q) = 100 · b · ln Σ e^(q_i / b)` and a trade costs the
 * difference in `C`. Prices are the outcome probabilities `e^(q_i/b) / Σ`.
 *
 * Rounding always goes against the trader: shares round down to a hundredth,
 * the charge for those shares rounds up to a whole point, the payout rounds
 * down to a whole point, and the average price shown rounds up.
 * @module shared/draft/lmsr
 */

/** What one share pays when its outcome happens. */
export const SHARE_PAYOUT = 100;

/** `ln Σ e^(x_i)` without overflow. */
function logSumExp(xs: readonly number[]): number {
  const max = Math.max(...xs);
  return max + Math.log(xs.reduce((sum, x) => sum + Math.exp(x - max), 0));
}

export function cost(q: readonly number[], b: number): number {
  return SHARE_PAYOUT * b * logSumExp(q.map(x => x / b));
}

/** Each outcome's chance, summing to 1. */
export function prices(q: readonly number[], b: number): number[] {
  const scaled = q.map(x => x / b);
  const total = logSumExp(scaled);
  return scaled.map(x => Math.exp(x - total));
}

/**
 * Starting shares that open the market at the given chances. Chances under
 * `floor` are lifted to it first (and the rest scaled down to make room),
 * which is what bounds the house's worst case.
 */
export function seed(chances: readonly number[], b: number, floor: number): number[] {
  const lifted = chances.map(p => Math.max(p, floor));
  const spare = 1 - lifted.filter((_, i) => chances[i] <= floor).length * floor;
  const rest = chances.reduce((sum, p) => (p > floor ? sum + p : sum), 0);
  return lifted.map((p, i) => b * Math.log(chances[i] <= floor ? floor : (p * spare) / rest));
}

/** The most the house can pay out beyond what it took in: `100 · b · ln(1 / p₀)`. */
export function worstCase(b: number, cheapestOpener: number): number {
  return SHARE_PAYOUT * b * Math.log(1 / cheapestOpener);
}

export interface Quote {
  outcome: number;
  shares: number;
  /** Whole points taken from the wallet. */
  charge: number;
  /** Whole points paid if the outcome happens. */
  payout: number;
  /** Points per 100-point share, one decimal, rounded up. */
  average: number;
}

/** `ln(1 + e^x)` without overflow or underflow. */
function softplus(x: number): number {
  return x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x));
}

/**
 * What a stake buys on one outcome. Buying `x` shares costs
 * `100 · b · ln(1 + p · (e^(x/b) − 1))`, so the shares a stake buys have a
 * closed form, `b · ln(1 + (e^k − 1) / p)`. It is taken in log space, from
 * `ln p` and `ln(e^k − 1)`, so neither side overflows or underflows at any
 * stake. The shares round down, and the charge is recomputed for the rounded
 * shares so it never exceeds the stake.
 */
export function quote(q: readonly number[], b: number, outcome: number, stake: number): Quote | null {
  const scaled = q.map(x => x / b);
  const lnP = scaled[outcome] - logSumExp(scaled);
  const k = stake / (SHARE_PAYOUT * b);
  const exact = b * softplus(k + Math.log(-Math.expm1(-k)) - lnP);
  // Whole hundredths of a share: a share pays 100, so this is also the payout in points.
  const hundredths = Math.floor(exact * 100);
  if (!Number.isFinite(exact) || hundredths < 1) {
    return null;
  }
  const shares = hundredths / 100;
  const bought = q.map((x, i) => (i === outcome ? x + shares : x));
  const charge = Math.min(stake, Math.ceil(cost(bought, b) - cost(q, b) - 1e-9));
  return { outcome, shares, charge, payout: hundredths, average: Math.ceil((charge / shares) * 10) / 10 };
}

/** The market after a quote fills. */
export function fill(q: readonly number[], filled: Quote): number[] {
  return q.map((x, i) => (i === filled.outcome ? x + filled.shares : x));
}

/** A chance as the whole number the board shows, held to 1–99. */
export function shownPrice(p: number): number {
  return Math.min(99, Math.max(1, Math.round(p * 100)));
}
