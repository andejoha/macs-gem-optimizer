/**
 * Exact socket assignment by pruned exhaustive search (branch and bound).
 *
 * The search returns the same plan value as trying every assignment of
 * inventory copies to sockets: it only skips branches that provably cannot
 * beat the best plan found so far. See `problem.ts` for the modeling
 * assumption that every socket is filled while a compatible copy remains.
 *
 * Structure used to keep the search small:
 *  - Star tiers are independent. Tier 1 only meets 1-star sockets, which
 *    belong to 1-star and 2-star main gems whose residual cost is fixed, so it
 *    is solved on its own. Tiers 2 and 5 are solved together because 5-star
 *    main gems turn both into one residual.
 *  - Within a component the search picks one candidate per main gem. A
 *    candidate is the set of copy classes placed in that gem's sockets, and
 *    candidates are tried best first.
 *  - A branch is dropped when its value plus the best each remaining main gem
 *    could still reach with the copies left cannot exceed the best plan.
 */

import { type Objective } from '../objectives';
import { evaluatePlan, type MainGemModel, type Plan, type PlanEvaluation, type Problem, residualOf, tierSupply } from '../problem';

/** Default upper limit on the candidates enumerated for one main gem, to fail loudly instead of running out of memory. */
const MAX_CANDIDATES_PER_MAIN_GEM = 4_000_000;

/** How many deadline checks pass between two reads of the clock. */
const CLOCK_INTERVAL = 1024;

export interface SolveOptions {
  objective: Objective;
  /** Stop searching after this many milliseconds and return the best plan found. */
  timeLimitMs?: number;
  /**
   * A valid plan to start from, typically the optimizer's own. It sharpens pruning without changing a proven
   * result, and is what the solver returns when the time limit expires before it finds anything better.
   */
  seedPlan?: Plan;
  /** Most candidates one main gem may have before the solver gives up on the scenario. */
  maxCandidatesPerMainGem?: number;
}

export interface SolveResult {
  plan: Plan;
  evaluation: PlanEvaluation;
  /** True when the whole search space was covered, so the plan is a proven optimum. */
  proven: boolean;
  /** Search nodes visited. */
  nodes: number;
}

/** One main gem as a search item: the tiers it is solved for within a component. */
interface Item {
  main: MainGemModel;
  tiers: number[];
  /** Unlocked socket counts aligned with `tiers`. */
  caps: number[];
  candidates: Candidate[];
}

/** A choice of copy classes for one item. */
interface Candidate {
  score: number;
  /** Class indexes placed per tier, aligned with the item's tiers. */
  tierSets: number[][];
  usageClasses: number[];
  usageCounts: number[];
}

class TimeLimitReached extends Error {}

/** Returns a function that throws once the deadline has passed, reading the clock only every `CLOCK_INTERVAL` calls. */
function makeDeadlineCheck(deadline: number): () => void {
  let calls = 0;
  return () => {
    if (calls++ % CLOCK_INTERVAL === 0 && Date.now() >= deadline) throw new TimeLimitReached();
  };
}

/** Solves the problem exactly, or as far as the time limit allows. */
export function solveSockets(problem: Problem, options: SolveOptions): SolveResult {
  if (options.timeLimitMs !== undefined && !(options.timeLimitMs >= 0 && Number.isFinite(options.timeLimitMs))) {
    throw new Error(`The time limit must be a finite number of milliseconds of at least 0, got ${options.timeLimitMs}`);
  }
  const checkDeadline = makeDeadlineCheck(options.timeLimitMs === undefined ? Infinity : Date.now() + options.timeLimitMs);
  const supply = tierSupply(problem);
  const plan: Plan = Object.fromEntries(
    problem.mains.map((main) => [main.mainGem.slotName, new Array<number | null>(main.mainGem.numSockets).fill(null)]),
  );
  const seedUsable = options.seedPlan !== undefined && evaluatePlan(problem, options.seedPlan).errors.length === 0;

  let nodes = 0;
  let proven = true;
  for (const componentTiers of [[1], [2, 5]]) {
    const items = buildItems(problem, componentTiers);
    if (items.length === 0) continue;
    const outcome = searchComponent(problem, items, componentTiers, supply, options, seedUsable ? options.seedPlan! : null, checkDeadline);
    nodes += outcome.nodes;
    proven = proven && outcome.proven;
    items.forEach((item, index) => placeCandidate(problem, item, outcome.choice[index], plan));
  }

  return { plan, evaluation: evaluatePlan(problem, plan), proven, nodes };
}

/** Creates the search items of a component: every main gem with unlocked sockets in the component's tiers. */
function buildItems(problem: Problem, componentTiers: readonly number[]): Item[] {
  const items: Item[] = [];
  for (const main of problem.mains) {
    const tiers = componentTiers.filter((tier) => (main.socketsByTier.get(tier)?.length ?? 0) > 0);
    if (tiers.length === 0) continue;
    items.push({ main, tiers, caps: tiers.map((tier) => main.socketsByTier.get(tier)!.length), candidates: [] });
  }
  // Large requirements first: they decide the most and prune the most.
  const priority = (item: Item) => (item.main.mainGem.starRating === 5 ? item.main.mainGem.requiredPower : -1);
  return items.sort((a, b) => priority(b) - priority(a));
}

/** Scores one choice of class sets for an item, excluding the constant residual of 1-star and 2-star main gems. */
function scoreChoice(problem: Problem, objective: Objective, item: Item, tierSets: readonly (readonly number[])[]): number {
  const { weights } = objective;
  const { mainGem, socketsByTier, requirements } = item.main;
  let contribution = 0;
  let dormant = 0;
  let resonance = 0;
  let bonuses = 0;
  item.tiers.forEach((tier, tierIndex) => {
    const held = new Map<number, number>();
    for (const classIndex of tierSets[tierIndex]) {
      const gemClass = problem.classes[classIndex];
      contribution += gemClass.contribution;
      dormant += gemClass.dormant;
      resonance += gemClass.resonance;
      held.set(gemClass.gemId, (held.get(gemClass.gemId) ?? 0) + 1);
    }
    for (const socketIndex of socketsByTier.get(tier)!) {
      const required = requirements[socketIndex];
      if (required && (held.get(required) ?? 0) > 0) {
        bonuses++;
        held.set(required, held.get(required)! - 1);
      }
    }
  });
  const residual = mainGem.starRating === 5 ? residualOf(mainGem, contribution) : 0;
  return weights.surplus * (-dormant - residual) + weights.resonance * resonance + weights.bonuses * bonuses;
}

/** Lists every multiset of `size` copies (as non-decreasing class indexes) drawn from `classes` within their counts. */
function multisetsOfSize(
  problem: Problem,
  classes: readonly number[],
  size: number,
  budget: { remaining: number },
  checkDeadline: () => void,
): number[][] {
  const result: number[][] = [];
  const current: number[] = [];
  const recurse = (start: number): void => {
    checkDeadline();
    if (current.length === size) {
      if (--budget.remaining < 0) throw new Error('Too many candidates for one main gem; shrink the scenario');
      result.push([...current]);
      return;
    }
    for (let position = start; position < classes.length; position++) {
      const classIndex = classes[position];
      const used = current.filter((value) => value === classIndex).length;
      if (used >= problem.classes[classIndex].count) continue;
      current.push(classIndex);
      recurse(position);
      current.pop();
    }
  };
  recurse(0);
  return result;
}

/** Fills in the sorted candidate list of an item. */
function enumerateCandidates(
  problem: Problem,
  options: SolveOptions,
  item: Item,
  supply: ReturnType<typeof tierSupply>,
  checkDeadline: () => void,
): void {
  const limit = options.maxCandidatesPerMainGem ?? MAX_CANDIDATES_PER_MAIN_GEM;
  const budget = { remaining: limit };
  const optionsPerTier = item.tiers.map((tier, tierIndex) => {
    const classes = problem.classes.flatMap((gemClass, index) => (gemClass.starRating === tier ? [index] : []));
    const { copies, sockets } = supply.get(tier)!;
    const cap = item.caps[tierIndex];
    // Copies are scarce only when they cannot fill every socket of the tier.
    const sizes = copies >= sockets ? [cap] : Array.from({ length: Math.min(cap, copies) + 1 }, (_, size) => size);
    return sizes.flatMap((size) => multisetsOfSize(problem, classes, size, budget, checkDeadline));
  });

  // The product of the tiers is what gets allocated, so it is limited before any candidate is built.
  if (optionsPerTier.reduce((count, options) => count * options.length, 1) > limit) {
    throw new Error('Too many candidates for one main gem; shrink the scenario');
  }

  const combine = (tierIndex: number, chosen: number[][]): void => {
    if (tierIndex === item.tiers.length) {
      checkDeadline();
      const counts = new Map<number, number>();
      for (const set of chosen) for (const classIndex of set) counts.set(classIndex, (counts.get(classIndex) ?? 0) + 1);
      item.candidates.push({
        score: scoreChoice(problem, options.objective, item, chosen),
        tierSets: [...chosen],
        usageClasses: [...counts.keys()],
        usageCounts: [...counts.values()],
      });
      return;
    }
    for (const option of optionsPerTier[tierIndex]) {
      chosen.push(option);
      combine(tierIndex + 1, chosen);
      chosen.pop();
    }
  };
  combine(0, []);
  item.candidates.sort((a, b) => b.score - a.score);
}

/** Reads the class sets a plan holds for an item. */
function choiceFromPlan(item: Item, plan: Plan): number[][] {
  const sockets = plan[item.main.mainGem.slotName];
  return item.tiers.map((tier) =>
    item.main.socketsByTier
      .get(tier)!
      .map((index) => sockets[index])
      .filter((classIndex): classIndex is number => classIndex !== null),
  );
}

interface ComponentOutcome {
  choice: Candidate[];
  proven: boolean;
  nodes: number;
}

/** Searches one component for the best choice per item. */
function searchComponent(
  problem: Problem,
  items: Item[],
  componentTiers: readonly number[],
  supply: ReturnType<typeof tierSupply>,
  options: SolveOptions,
  seedPlan: Plan | null,
  checkDeadline: () => void,
): ComponentOutcome {
  const remainingClasses = problem.classes.map((gemClass) => gemClass.count);
  const remainingCopies = new Map(componentTiers.map((tier) => [tier, supply.get(tier)?.copies ?? 0]));
  // Copies that must stay unplaced because there are more copies than sockets.
  const leftover = new Map(
    componentTiers.map((tier) => [tier, Math.max(0, (supply.get(tier)?.copies ?? 0) - (supply.get(tier)?.sockets ?? 0))]),
  );
  // Sockets of each tier in the items after position i.
  const capsAfter = items.map(
    (_, position) =>
      new Map(
        componentTiers.map((tier) => [
          tier,
          items.slice(position + 1).reduce((sum, item) => sum + (item.caps[item.tiers.indexOf(tier)] ?? 0), 0),
        ]),
      ),
  );

  let best = -Infinity;
  let bestChoice: Candidate[] | null = null;
  if (seedPlan !== null) {
    const seedChoice = items.map((item) => {
      const tierSets = choiceFromPlan(item, seedPlan);
      return { score: scoreChoice(problem, options.objective, item, tierSets), tierSets, usageClasses: [], usageCounts: [] };
    });
    best = seedChoice.reduce((sum, candidate) => sum + candidate.score, 0);
    bestChoice = seedChoice;
  }

  const isUsable = (candidate: Candidate): boolean =>
    candidate.usageClasses.every((classIndex, k) => remainingClasses[classIndex] >= candidate.usageCounts[k]);

  /** Best score item `position` can still reach with the copies left, or -Infinity when none fits. */
  const bestReachable = (position: number): number => {
    for (const candidate of items[position].candidates) {
      checkDeadline();
      if (isUsable(candidate)) return candidate.score;
    }
    return -Infinity;
  };

  /** Whether placing `candidate` at `position` can still end with the required unplaced copies per tier. */
  const keepsTotalsReachable = (item: Item, position: number, candidate: Candidate): boolean =>
    item.tiers.every((tier, tierIndex) => {
      const afterThis = remainingCopies.get(tier)! - candidate.tierSets[tierIndex].length - leftover.get(tier)!;
      return afterThis >= 0 && afterThis <= capsAfter[position].get(tier)!;
    });

  const chosen: Candidate[] = new Array<Candidate>(items.length);
  let nodes = 0;
  const visit = (position: number, value: number): void => {
    nodes++;
    checkDeadline();
    if (position === items.length) {
      if (value > best) {
        best = value;
        bestChoice = [...chosen];
      }
      return;
    }

    let restBound = 0;
    for (let later = position + 1; later < items.length; later++) restBound += bestReachable(later);
    const item = items[position];
    for (const candidate of item.candidates) {
      checkDeadline();
      if (value + candidate.score + restBound <= best) break;
      if (!isUsable(candidate) || !keepsTotalsReachable(item, position, candidate)) continue;

      candidate.usageClasses.forEach((classIndex, k) => (remainingClasses[classIndex] -= candidate.usageCounts[k]));
      item.tiers.forEach((tier, tierIndex) => remainingCopies.set(tier, remainingCopies.get(tier)! - candidate.tierSets[tierIndex].length));
      chosen[position] = candidate;
      visit(position + 1, value + candidate.score);
      candidate.usageClasses.forEach((classIndex, k) => (remainingClasses[classIndex] += candidate.usageCounts[k]));
      item.tiers.forEach((tier, tierIndex) => remainingCopies.set(tier, remainingCopies.get(tier)! + candidate.tierSets[tierIndex].length));
    }
  };

  let proven = true;
  try {
    for (const item of items) enumerateCandidates(problem, options, item, supply, checkDeadline);
    visit(0, 0);
  } catch (error) {
    if (!(error instanceof TimeLimitReached)) throw error;
    proven = false;
  }
  if (bestChoice === null) throw new Error('The time limit expired before any plan was found; pass a seed plan or a longer limit');
  return { choice: bestChoice, proven, nodes };
}

/** Writes a candidate into `plan`, putting each copy where it activates a bonus whenever possible. */
function placeCandidate(problem: Problem, item: Item, candidate: Candidate, plan: Plan): void {
  const sockets = plan[item.main.mainGem.slotName];
  item.tiers.forEach((tier, tierIndex) => {
    const remaining = [...candidate.tierSets[tierIndex]];
    const free: number[] = [];
    for (const socketIndex of item.main.socketsByTier.get(tier)!) {
      const required = item.main.requirements[socketIndex];
      const match = remaining.findIndex((classIndex) => required && problem.classes[classIndex].gemId === required);
      if (match === -1) {
        free.push(socketIndex);
      } else {
        sockets[socketIndex] = remaining.splice(match, 1)[0];
      }
    }
    for (const socketIndex of free) {
      if (remaining.length > 0) sockets[socketIndex] = remaining.shift()!;
    }
  });
}
