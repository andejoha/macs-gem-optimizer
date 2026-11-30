/**
 * Feature configurations the benchmark can measure. A configuration is one
 * combination of the player settings `runOptimization` accepts; each has its
 * own objective, solver version and results file.
 */

import type { BonusMode } from '../src/core/models';
import { type Objective, socketsObjective } from './objectives';

export interface FeatureConfiguration {
  /** Stable short id, used in file names and CLI flags. */
  id: string;
  description: string;
  enableUpgrades: boolean;
  convert1Star: boolean;
  bonusMode: BonusMode;
  objective: Objective;
  /** Bump when the solver for this configuration changes in a way that can alter its optimum. */
  solverVersion: number;
}

export const CONFIGURATIONS: readonly FeatureConfiguration[] = [
  {
    id: 'sockets',
    description: 'Socket assignment only: no upgrades, no rank-1 conversion, bonus mode off',
    enableUpgrades: false,
    convert1Star: false,
    bonusMode: 'off',
    objective: socketsObjective,
    solverVersion: 1,
  },
];

/** Returns the configuration with the given id, or throws listing the known ids. */
export function getConfiguration(id: string): FeatureConfiguration {
  const configuration = CONFIGURATIONS.find((candidate) => candidate.id === id);
  if (configuration === undefined) {
    throw new Error(`Unknown configuration '${id}'. Known configurations: ${CONFIGURATIONS.map((candidate) => candidate.id).join(', ')}`);
  }
  return configuration;
}
