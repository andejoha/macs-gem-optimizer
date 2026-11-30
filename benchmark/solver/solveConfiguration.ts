/**
 * Entry point of the offline solver: picks the solver layers for a feature
 * configuration. Each additional feature adds a branch here that builds on
 * `solveSockets`.
 */

import type { FeatureConfiguration } from '../configurations';
import type { Problem } from '../problem';
import { type SolveOptions, type SolveResult, solveSockets } from './socketSolver';

/** Solves the problem for `configuration`. Throws for configurations without a solver yet. */
export function solveConfiguration(
  configuration: FeatureConfiguration,
  problem: Problem,
  options: Omit<SolveOptions, 'objective'>,
): SolveResult {
  switch (configuration.id) {
    case 'sockets':
      return solveSockets(problem, { ...options, objective: configuration.objective });
    default:
      throw new Error(`No exact solver exists yet for configuration '${configuration.id}'`);
  }
}
