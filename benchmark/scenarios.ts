/**
 * Benchmark scenarios: a request (pool, gear setup, inventory) with a stable
 * id. Generated scenarios are committed as a file so a change to the
 * generator never silently changes them; real scenarios are export codes
 * from the app.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GEM_INFO } from '../src/core/api/gemData';
import type { GemSetup, GemSetupItem, InventoryItem, OptimizeRequest } from '../src/core/api/types';
import { SLOT_ORDER } from '../src/core/constants';
import { COST_TABLES, GEM_LIST } from '../src/core/data';
import { getSortedRanks } from '../src/core/upgrades';
import { makeSeededRandom } from '../src/core/util/random';
import { buildOptimizeRequest } from '../src/utils/optimizeRequest';
import { decodeSetup } from '../src/utils/setupCodec';

export interface Scenario {
  id: string;
  source: 'generated' | 'real';
  size: 'small' | 'medium' | 'large' | 'real';
  request: OptimizeRequest;
}

export const BENCHMARK_DIRECTORY = join(import.meta.dirname);
export const GENERATED_SCENARIOS_PATH = join(BENCHMARK_DIRECTORY, 'scenarios', 'generated.json');
export const REAL_SCENARIOS_DIRECTORY = join(BENCHMARK_DIRECTORY, 'scenarios', 'real');

/** Shape of one generated scenario size. */
interface SizeProfile {
  size: 'small' | 'medium' | 'large';
  count: number;
  /** Equipped gems per star tier. */
  mains: Record<1 | 2 | 5, number>;
  /** Inventory copies per star tier. */
  copies: Record<1 | 2 | 5, number>;
}

const SIZE_PROFILES: readonly SizeProfile[] = [
  { size: 'small', count: 6, mains: { 5: 2, 2: 1, 1: 0 }, copies: { 5: 7, 2: 12, 1: 6 } },
  { size: 'medium', count: 6, mains: { 5: 3, 2: 2, 1: 1 }, copies: { 5: 9, 2: 16, 1: 10 } },
  { size: 'large', count: 4, mains: { 5: 4, 2: 2, 1: 2 }, copies: { 5: 12, 2: 22, 1: 14 } },
];

/** Highest whole inventory rank generated per star tier. */
const MAX_INVENTORY_RANK: Record<1 | 2 | 5, number> = { 5: 6, 2: 8, 1: 8 };
/** Target rank choices per star tier of the equipped gem. */
const TARGET_RANKS: Record<1 | 2 | 5, readonly string[]> = {
  5: ['5', '6', '7', '7', '8', '8', '9'],
  2: ['3', '5', '7', '8', '9'],
  1: ['3', '7', '8', '10'],
};

/** Generates the benchmark scenarios deterministically from `seed`. */
export function generateScenarios(seed: number): Scenario[] {
  const random = makeSeededRandom(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const gemsOfTier = (tier: number) => GEM_LIST.filter((gem) => gem.starRating === tier);

  const scenarios: Scenario[] = [];
  for (const profile of SIZE_PROFILES) {
    for (let number = 1; number <= profile.count; number++) {
      const slots = [...SLOT_ORDER].sort(() => random() - 0.5);
      const gemSetup: GemSetup = {};
      const requiredIds: Record<number, number[]> = { 1: [], 2: [], 5: [] };

      for (const tier of [5, 2, 1] as const) {
        const chosen = new Set<number>();
        for (let i = 0; i < profile.mains[tier]; i++) {
          let gem = pick(gemsOfTier(tier));
          while (chosen.has(gem.id)) gem = pick(gemsOfTier(tier));
          chosen.add(gem.id);
          const item: GemSetupItem = {
            gem_id: gem.id,
            target_rank: pick(TARGET_RANKS[tier]),
            active_stars: tier === 5 ? 2 + Math.floor(random() * 4) : 1,
          };
          gemSetup[slots.pop()!] = item;
          for (const required of gem.bonusGemIds) requiredIds[Math.floor(required / 1000)].push(required);
        }
      }

      const inventory: InventoryItem[] = [];
      for (const tier of [5, 2, 1] as const) {
        const ranks = getSortedRanks(tier).filter((rank) => rank !== '0' && Number.parseFloat(rank) <= MAX_INVENTORY_RANK[tier]);
        for (let i = 0; i < profile.copies[tier]; i++) {
          const useRequired = requiredIds[tier].length > 0 && random() < 0.5;
          const gemId = useRequired ? pick(requiredIds[tier]) : pick(gemsOfTier(tier)).id;
          inventory.push({
            gem_id: gemId,
            rank: ranks[Math.floor(random() ** 2 * ranks.length)],
            active_stars: tier === 5 ? 1 + Math.floor(random() * 5) : 1,
            locked: random() < 0.1,
          });
        }
      }

      const requiredTotal = Object.values(gemSetup).reduce(
        (sum, item) =>
          sum + COST_TABLES.get(GEM_LIST.find((gem) => gem.id === item.gem_id)!.starRating)!.get(item.target_rank)!.requiredGemPower,
        0,
      );
      scenarios.push({
        id: `${profile.size}-${number}`,
        source: 'generated',
        size: profile.size,
        request: { gem_power: Math.round((random() * requiredTotal) / 2), gem_setup: gemSetup, inventory },
      });
    }
  }
  return scenarios;
}

/** Loads the committed generated scenarios. */
export function loadGeneratedScenarios(): Scenario[] {
  return JSON.parse(readFileSync(GENERATED_SCENARIOS_PATH, 'utf8')) as Scenario[];
}

/** Loads real setups: every `*.txt` file in the real scenarios directory holds one export code from the app. */
export function loadRealScenarios(): Scenario[] {
  const gemById = new Map(GEM_INFO.map((gem) => [gem.id, gem]));
  return readdirSync(REAL_SCENARIOS_DIRECTORY)
    .filter((file) => file.endsWith('.txt'))
    .sort()
    .map((file) => {
      const state = decodeSetup(readFileSync(join(REAL_SCENARIOS_DIRECTORY, file), 'utf8').trim(), gemById);
      return {
        id: `real-${file.replace(/\.txt$/, '')}`,
        source: 'real' as const,
        size: 'real' as const,
        request: buildOptimizeRequest(state),
      };
    });
}

/** Every scenario the benchmark knows: generated first, then real. */
export function loadScenarios(): Scenario[] {
  return [...loadGeneratedScenarios(), ...loadRealScenarios()];
}
