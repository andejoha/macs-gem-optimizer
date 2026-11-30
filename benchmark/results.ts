/** Stored optimum results, one file per feature configuration. */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SOCKET_STAR_TYPE, SOCKET_UNLOCK_RANK } from '../src/core/constants';
import { BASE_POWER } from '../src/core/constants';
import { COST_TABLES, GEM_LIST, RESONANCE_1STAR, RESONANCE_2STAR, RESONANCE_5STAR } from '../src/core/data';
import type { FeatureConfiguration } from './configurations';
import type { PlanTotals } from './objectives';
import type { StoredPlan } from './problem';
import { BENCHMARK_DIRECTORY, type Scenario } from './scenarios';

export interface OptimumRecord {
  scenarioId: string;
  /** Hash of everything the optimum depends on; a mismatch marks the record stale. */
  fingerprint: string;
  /** False when the search hit its time limit, so the optimum is only the best plan found. */
  proven: boolean;
  solveSeconds: number;
  optimum: { totals: PlanTotals; plan: StoredPlan };
}

export interface ResultsFile {
  configuration: string;
  records: OptimumRecord[];
}

/** Path of the committed results file of a configuration. */
export function resultsPath(configurationId: string): string {
  return join(BENCHMARK_DIRECTORY, 'results', `${configurationId}.json`);
}

/** Reads a results file, or returns an empty one when none exists yet. */
export function readResults(configurationId: string): ResultsFile {
  const path = resultsPath(configurationId);
  if (!existsSync(path)) return { configuration: configurationId, records: [] };
  return JSON.parse(readFileSync(path, 'utf8')) as ResultsFile;
}

/** Writes a results file, keeping records in scenario id order so diffs stay small. */
export function writeResults(results: ResultsFile): void {
  const path = resultsPath(results.configuration);
  mkdirSync(dirname(path), { recursive: true });
  const records = [...results.records].sort((a, b) => a.scenarioId.localeCompare(b.scenarioId, 'en', { numeric: true }));
  writeFileSync(path, `${JSON.stringify({ ...results, records }, null, 2)}\n`);
}

/** The game data every optimum depends on. */
const gameDataFingerprint = createHash('sha256')
  .update(
    JSON.stringify({
      costs: [...COST_TABLES].map(([star, table]) => [star, [...table]]),
      resonance: [[...RESONANCE_1STAR], [...RESONANCE_2STAR], [...RESONANCE_5STAR]],
      gems: GEM_LIST,
      basePower: BASE_POWER,
      socketTypes: SOCKET_STAR_TYPE,
      unlockRanks: SOCKET_UNLOCK_RANK,
    }),
  )
  .digest('hex');

/** Fingerprint of one scenario's optimum under a configuration. */
export function fingerprintOf(configuration: FeatureConfiguration, scenario: Scenario): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        gameData: gameDataFingerprint,
        configuration: configuration.id,
        solver: configuration.solverVersion,
        request: scenario.request,
      }),
    )
    .digest('hex');
}
