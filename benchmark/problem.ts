/**
 * Socket assignment problem model and plan evaluation for the accuracy
 * benchmark. Evaluation uses only the game rules and catalog data, never the
 * optimizer's pipeline, so it stays independent of the code being measured.
 *
 * Modeling assumption: every unlocked socket is filled while a compatible
 * copy remains, which is how the optimizer treats sockets that add no needed
 * power (docs/SPEC.md, "Resonance"). A plan that leaves a socket empty
 * although a copy is left over is invalid.
 */

import { requestToDomain } from '../src/core/api/converters';
import type { OptimizeRequest, OptimizeResponse } from '../src/core/api/types';
import { SOCKET_STAR_TYPE } from '../src/core/constants';
import { COST_TABLES, GEM_LIST } from '../src/core/data';
import type { MainGem } from '../src/core/models';
import { computeBaseResonance, computeExtractablePower, computeSocketResonanceBonus } from '../src/core/rules';
import type { PlanTotals } from './objectives';

/** Inventory copies that behave identically in every socket. */
export interface GemClass {
  /** Representative `gemId|rank|activeStars` of the class. */
  key: string;
  gemId: number;
  starRating: number;
  rank: string;
  activeStars: number;
  count: number;
  contribution: number;
  /** Gem power recovered when a copy of this class is left unsocketed. */
  dormant: number;
  /** Resonance a copy adds when socketed. */
  resonance: number;
}

/** One equipped gem with the sockets it has unlocked, grouped by the star tier they accept. */
export interface MainGemModel {
  mainGem: MainGem;
  /** Unlocked socket indexes per accepted star tier. */
  socketsByTier: ReadonlyMap<number, readonly number[]>;
  /** Gem id that activates each socket's bonus, by socket index (0 when none). */
  requirements: readonly number[];
}

/** A fixed assignment problem: pool, equipped gems and the inventory grouped into classes. */
export interface Problem {
  availablePower: number;
  mains: readonly MainGemModel[];
  classes: readonly GemClass[];
  /** Maps each raw `gemId|rank|activeStars` of the inventory to its class index. */
  classIndexByKey: ReadonlyMap<string, number>;
  /** Gem power recovered when the whole inventory is left unsocketed. */
  totalDormantPower: number;
}

/** A plan: per slot name, the class index placed in each unlocked socket (null when empty). */
export type Plan = Record<string, (number | null)[]>;

/** A plan in storable form: per slot name, the `gemId|rank|activeStars` key in each unlocked socket. */
export type StoredPlan = Record<string, (string | null)[]>;

const bonusTable: ReadonlyMap<number, readonly number[]> = new Map(GEM_LIST.map((gem) => [gem.id, gem.bonusGemIds]));

/** Builds the problem for a request. Throws a ValidationError when the request is invalid. */
export function buildProblem(request: OptimizeRequest): Problem {
  const domain = requestToDomain(request);

  const mains: MainGemModel[] = domain.mainGems.map((mainGem) => {
    const tierOfSocket = SOCKET_STAR_TYPE[mainGem.starRating];
    const socketsByTier = new Map<number, number[]>();
    for (let index = 0; index < mainGem.numSockets; index++) {
      const tier = tierOfSocket[index];
      socketsByTier.set(tier, [...(socketsByTier.get(tier) ?? []), index]);
    }
    return { mainGem, socketsByTier, requirements: bonusTable.get(mainGem.gemId) ?? [] };
  });

  // A gem id only matters for the bonus it can activate. Copies whose id no
  // equipped gem requires and that agree on every number are one class.
  const requiredIds = new Set(mains.flatMap((main) => main.requirements.slice(0, main.mainGem.numSockets)));
  const classes: GemClass[] = [];
  const classIndexByKey = new Map<string, number>();
  const classIndexBySignature = new Map<string, number>();
  for (const gem of domain.inventory) {
    const key = `${gem.gemId}|${gem.rank}|${gem.activeStars}`;
    if (classIndexByKey.has(key)) {
      classes[classIndexByKey.get(key)!].count++;
      continue;
    }
    const dormant = computeExtractablePower(gem.rank, COST_TABLES.get(gem.starRating)!);
    const resonance = computeSocketResonanceBonus(gem.starRating, gem.activeStars, gem.rank);
    const signature = requiredIds.has(gem.gemId) ? key : `${gem.starRating}|${gem.contribution}|${dormant}|${resonance}`;
    let index = classIndexBySignature.get(signature);
    if (index === undefined) {
      index = classes.length;
      classIndexBySignature.set(signature, index);
      classes.push({
        key,
        gemId: gem.gemId,
        starRating: gem.starRating,
        rank: gem.rank,
        activeStars: gem.activeStars,
        count: 0,
        contribution: gem.contribution,
        dormant,
        resonance,
      });
    }
    classes[index].count++;
    classIndexByKey.set(key, index);
  }

  const totalDormantPower = classes.reduce((sum, gemClass) => sum + gemClass.count * gemClass.dormant, 0);
  return { availablePower: domain.availablePower, mains, classes, classIndexByKey, totalDormantPower };
}

/** Number of copies and unlocked sockets per star tier. */
export function tierSupply(problem: Problem): Map<number, { copies: number; sockets: number }> {
  const supply = new Map<number, { copies: number; sockets: number }>();
  const entry = (tier: number) => {
    if (!supply.has(tier)) supply.set(tier, { copies: 0, sockets: 0 });
    return supply.get(tier)!;
  };
  for (const gemClass of problem.classes) entry(gemClass.starRating).copies += gemClass.count;
  for (const main of problem.mains) {
    for (const [tier, sockets] of main.socketsByTier) entry(tier).sockets += sockets.length;
  }
  return supply;
}

/** Residual power a main gem draws from the pool, given the gem power socketed in it (docs/SPEC.md §2). */
export function residualOf(mainGem: MainGem, socketedContribution: number): number {
  return mainGem.starRating === 5 ? Math.max(0, mainGem.requiredPower - socketedContribution) : mainGem.requiredPower;
}

/** The evaluation of a plan: its totals, and the reasons it is not a valid plan (empty when valid). */
export interface PlanEvaluation {
  totals: PlanTotals;
  errors: string[];
}

/** Evaluates `plan` against the rules, reporting every way it breaks the problem's constraints. */
export function evaluatePlan(problem: Problem, plan: Plan): PlanEvaluation {
  const errors: string[] = [];
  const used = new Array<number>(problem.classes.length).fill(0);
  const placedByTier = new Map<number, number>();
  let socketedDormant = 0;
  let residual = 0;
  let resonance = 0;
  let bonuses = 0;

  for (const main of problem.mains) {
    const { mainGem } = main;
    const sockets = plan[mainGem.slotName] ?? [];
    let contribution = 0;
    resonance += computeBaseResonance(mainGem.targetRank, mainGem.activeStars, mainGem.starRating);

    for (let index = 0; index < mainGem.numSockets; index++) {
      const classIndex = sockets[index] ?? null;
      if (classIndex === null) continue;
      const gemClass = problem.classes[classIndex];
      if (gemClass.starRating !== SOCKET_STAR_TYPE[mainGem.starRating][index]) {
        errors.push(`${mainGem.slotName} socket ${index} holds a ${gemClass.starRating}-star gem`);
      }
      used[classIndex]++;
      placedByTier.set(gemClass.starRating, (placedByTier.get(gemClass.starRating) ?? 0) + 1);
      contribution += gemClass.contribution;
      socketedDormant += gemClass.dormant;
      resonance += gemClass.resonance;
      if (main.requirements[index] && main.requirements[index] === gemClass.gemId) bonuses++;
    }
    residual += residualOf(mainGem, contribution);
  }

  problem.classes.forEach((gemClass, index) => {
    if (used[index] > gemClass.count) errors.push(`${gemClass.key} used ${used[index]} times but only ${gemClass.count} owned`);
  });
  for (const [tier, { copies, sockets }] of tierSupply(problem)) {
    const expected = Math.min(copies, sockets);
    const placed = placedByTier.get(tier) ?? 0;
    if (placed !== expected) errors.push(`${tier}-star sockets hold ${placed} gems but ${expected} must be filled`);
  }

  const surplus = problem.availablePower + problem.totalDormantPower - socketedDormant - residual;
  return { totals: { surplus, resonance, bonuses }, errors };
}

/**
 * Reads the socket contents out of an optimizer response. Returns null when
 * a socketed gem is not in the request's inventory, which no valid response
 * can contain.
 */
export function planFromResponse(problem: Problem, response: OptimizeResponse): Plan | null {
  const plan: Plan = {};
  for (const main of problem.mains) {
    const slot = response.gem_results[main.mainGem.slotName as keyof OptimizeResponse['gem_results']];
    const sockets: (number | null)[] = new Array<number | null>(main.mainGem.numSockets).fill(null);
    for (const socket of slot?.sockets ?? []) {
      // The response numbers sockets from 1.
      const socketIndex = socket.socket_index - 1;
      if (socket.status !== 'assigned' || socketIndex >= sockets.length) continue;
      const index = problem.classIndexByKey.get(
        `${socket.assigned_gem_id}|${socket.assigned_gem_rank}|${socket.assigned_gem_active_stars}`,
      );
      if (index === undefined) return null;
      sockets[socketIndex] = index;
    }
    plan[main.mainGem.slotName] = sockets;
  }
  return plan;
}

/** Converts a plan to its storable form. */
export function storePlan(problem: Problem, plan: Plan): StoredPlan {
  return Object.fromEntries(
    Object.entries(plan).map(([slot, sockets]) => [slot, sockets.map((index) => (index === null ? null : problem.classes[index].key))]),
  );
}
