/**
 * Ranking of plans for the accuracy benchmark. A plan is summarized by three
 * totals; an objective turns them into one number so plans can be compared
 * and summed per main gem.
 */

/** The measurable outcome of a complete socket plan. */
export interface PlanTotals {
  /** Gem power left over: available power plus dormant power minus residual cost. */
  surplus: number;
  /** Resonance summed over all main gems. */
  resonance: number;
  /** Number of activated bonus sockets. */
  bonuses: number;
}

/**
 * How a configuration ranks plans. The score is a weighted sum, so the exact
 * solver can add up scores of independent parts; weights must make the
 * ranking lexicographic over the totals.
 */
export interface Objective {
  id: string;
  /** Weights per total, highest priority first. */
  weights: Readonly<PlanTotals>;
}

/** Exclusive upper bounds on the totals the sockets weights keep apart. The game's maximum resonance is about 10,000. */
const RESONANCE_RANGE = 1_000_000;
const BONUS_RANGE = 100;
/** Surplus is the largest weighted term; its magnitude must stay below this for sums of scores to be exact. */
const MAX_SURPLUS = Math.floor(Number.MAX_SAFE_INTEGER / (RESONANCE_RANGE * BONUS_RANGE)) / 2;

/** Surplus first, then resonance, then activated bonuses. */
export const socketsObjective: Objective = {
  id: 'sockets',
  weights: { surplus: RESONANCE_RANGE * BONUS_RANGE, resonance: BONUS_RANGE, bonuses: 1 },
};

/** Returns the single comparable number for `totals`; higher is better. */
export function scoreTotals(objective: Objective, totals: PlanTotals): number {
  if (
    objective === socketsObjective &&
    (totals.resonance >= RESONANCE_RANGE || totals.bonuses >= BONUS_RANGE || Math.abs(totals.surplus) > MAX_SURPLUS)
  ) {
    throw new Error(`Totals exceed the range the '${objective.id}' weights can rank: ${JSON.stringify(totals)}`);
  }
  return (
    totals.surplus * objective.weights.surplus + totals.resonance * objective.weights.resonance + totals.bonuses * objective.weights.bonuses
  );
}
