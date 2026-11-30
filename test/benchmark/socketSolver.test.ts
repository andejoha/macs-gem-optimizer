import { describe, expect, it } from 'vitest';
import { runOptimization } from '../../src/core/api/runOptimization';
import type { InventoryItem, OptimizeRequest } from '../../src/core/api/types';
import { GEM_LIST } from '../../src/core/data';
import { getSortedRanks } from '../../src/core/upgrades';
import { makeSeededRandom } from '../../src/core/util/random';
import { scoreTotals, socketsObjective } from '../../benchmark/objectives';
import { buildProblem, evaluatePlan, type Plan, planFromResponse, type Problem } from '../../benchmark/problem';
import { generateScenarios } from '../../benchmark/scenarios';
import { solveSockets } from '../../benchmark/solver/socketSolver';
import { SOCKET_STAR_TYPE } from '../../src/core/constants';

/** A tiny scenario: a 5-star gem at rank 6 (4 sockets) and a 2-star gem at rank 5 (2 sockets). */
function tinyRequest(seed: number, copies: number): OptimizeRequest {
  const random = makeSeededRandom(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const fiveStar = GEM_LIST.find((gem) => gem.id === 5001)!;
  const twoStar = GEM_LIST.find((gem) => gem.id === 2001)!;
  const requiredIds = [...fiveStar.bonusGemIds, ...twoStar.bonusGemIds];

  const inventory: InventoryItem[] = [];
  for (let i = 0; i < copies; i++) {
    const tier = pick([1, 2, 2, 2, 5, 5]);
    const ranks = getSortedRanks(tier).filter((rank) => rank !== '0' && Number.parseFloat(rank) <= 5);
    const candidates = GEM_LIST.filter((gem) => gem.starRating === tier);
    const requiredOfTier = requiredIds.filter((id) => Math.floor(id / 1000) === tier);
    const gemId = requiredOfTier.length > 0 && random() < 0.6 ? pick(requiredOfTier) : pick(candidates).id;
    inventory.push({ gem_id: gemId, rank: pick(ranks), active_stars: tier === 5 ? 1 + Math.floor(random() * 5) : 1 });
  }
  return {
    gem_power: 0,
    gem_setup: {
      head: { gem_id: 5001, target_rank: '6', active_stars: 4 },
      chest: { gem_id: 2001, target_rank: '5', active_stars: 1 },
    },
    inventory,
  };
}

/** Tries every way to leave each socket empty or put any unused copy of its tier in it, keeping the best valid plan. */
function bestByEnumeration(problem: Problem): number {
  const sockets = problem.mains.flatMap((main) =>
    Array.from({ length: main.mainGem.numSockets }, (_, index) => ({
      slot: main.mainGem.slotName,
      index,
      tier: SOCKET_STAR_TYPE[main.mainGem.starRating][index],
    })),
  );
  const copies = problem.classes.flatMap((gemClass, classIndex) => Array.from({ length: gemClass.count }, () => classIndex));
  const plan: Plan = Object.fromEntries(
    problem.mains.map((main) => [main.mainGem.slotName, new Array<number | null>(main.mainGem.numSockets).fill(null)]),
  );
  const used = new Array<boolean>(copies.length).fill(false);
  let best = -Infinity;

  const fill = (position: number): void => {
    if (position === sockets.length) {
      const { totals, errors } = evaluatePlan(problem, plan);
      if (errors.length === 0) best = Math.max(best, scoreTotals(socketsObjective, totals));
      return;
    }
    const socket = sockets[position];
    plan[socket.slot][socket.index] = null;
    fill(position + 1);
    for (let copy = 0; copy < copies.length; copy++) {
      if (used[copy] || problem.classes[copies[copy]].starRating !== socket.tier) continue;
      used[copy] = true;
      plan[socket.slot][socket.index] = copies[copy];
      fill(position + 1);
      plan[socket.slot][socket.index] = null;
      used[copy] = false;
    }
  };
  fill(0);
  return best;
}

describe('socketSolver', () => {
  it.each([3, 4, 5, 6, 7])('matches enumeration of every assignment with %i copies', (copies) => {
    for (let seed = 1; seed <= 4; seed++) {
      const problem = buildProblem(tinyRequest(seed * 100 + copies, copies));
      const solved = solveSockets(problem, { objective: socketsObjective });
      expect(solved.proven).toBe(true);
      expect(solved.evaluation.errors).toEqual([]);
      expect(scoreTotals(socketsObjective, solved.evaluation.totals)).toBe(bestByEnumeration(problem));
    }
  });

  it('returns the same optimum when started from the optimizer plan', () => {
    for (const scenario of generateScenarios(7).slice(0, 4)) {
      const problem = buildProblem(scenario.request);
      const seedPlan = planFromResponse(problem, runOptimization(scenario.request, false, false, 'off')) ?? undefined;
      const unseeded = solveSockets(problem, { objective: socketsObjective });
      const seeded = solveSockets(problem, { objective: socketsObjective, seedPlan });

      expect(unseeded.proven).toBe(true);
      expect(seeded.proven).toBe(true);
      expect(scoreTotals(socketsObjective, seeded.evaluation.totals)).toBe(scoreTotals(socketsObjective, unseeded.evaluation.totals));
    }
  });

  it('returns the seed plan, unproven, when the time limit expires first', () => {
    const scenario = generateScenarios(7).find((candidate) => candidate.size === 'medium')!;
    const problem = buildProblem(scenario.request);
    const seedPlan = planFromResponse(problem, runOptimization(scenario.request, false, false, 'off'))!;
    const solved = solveSockets(problem, { objective: socketsObjective, timeLimitMs: 0, seedPlan });

    expect(solved.proven).toBe(false);
    expect(solved.evaluation.errors).toEqual([]);
    expect(solved.evaluation.totals).toEqual(evaluatePlan(problem, seedPlan).totals);
  });

  it('rejects a time limit that is not a finite, non-negative number', () => {
    const problem = buildProblem(tinyRequest(1, 4));
    for (const timeLimitMs of [Number.NaN, -1, Infinity]) {
      expect(() => solveSockets(problem, { objective: socketsObjective, timeLimitMs })).toThrow(/time limit/);
    }
  });

  it('gives up before building candidates when a main gem has more than the limit', () => {
    const scenario = generateScenarios(7).find((candidate) => candidate.size === 'medium')!;
    const problem = buildProblem(scenario.request);

    expect(() => solveSockets(problem, { objective: socketsObjective, maxCandidatesPerMainGem: 50 })).toThrow(/Too many candidates/);
  });
});

describe('evaluatePlan', () => {
  it("reproduces the optimizer's own surplus, resonance and bonus totals", () => {
    for (const scenario of generateScenarios(11)
      .filter((candidate) => candidate.size !== 'large')
      .slice(0, 6)) {
      const problem = buildProblem(scenario.request);
      const response = runOptimization(scenario.request, false, false, 'off');
      const plan = planFromResponse(problem, response)!;
      const { totals, errors } = evaluatePlan(problem, plan);

      expect(errors).toEqual([]);
      expect(totals.surplus).toBe(response.summary.surplus_or_shortfall);
      expect(totals.resonance).toBe(response.summary.total_resonance);
      const bonuses = Object.values(response.gem_results).reduce((sum, slot) => sum + (slot?.bonuses_activated ?? 0), 0);
      expect(totals.bonuses).toBe(bonuses);
    }
  });

  it('rejects a plan that leaves a socket empty while a copy remains', () => {
    const problem = buildProblem(tinyRequest(1, 7));
    const empty: Plan = Object.fromEntries(
      problem.mains.map((main) => [main.mainGem.slotName, new Array<number | null>(main.mainGem.numSockets).fill(null)]),
    );
    expect(evaluatePlan(problem, empty).errors.length).toBeGreaterThan(0);
  });
});
