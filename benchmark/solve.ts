/**
 * Offline solver (`npm run benchmark:solve`): computes the proven optimum of
 * every scenario and stores it in `benchmark/results/<configuration>.json`.
 *
 * Flags: --config <id>, --only <scenario id>, --time-limit <seconds>, --force
 * (re-solve entries whose stored fingerprint still matches).
 */

import { runOptimization } from '../src/core/api/runOptimization';
import { parseArguments } from './cli';
import { CONFIGURATIONS, getConfiguration } from './configurations';
import { buildProblem, evaluatePlan, planFromResponse, storePlan } from './problem';
import { fingerprintOf, readResults, writeResults } from './results';
import { loadScenarios } from './scenarios';
import { solveConfiguration } from './solver/solveConfiguration';

const args = parseArguments(process.argv.slice(2));
const configurations = args.has('config') ? [getConfiguration(args.get('config')!)] : CONFIGURATIONS;
const timeLimitMs = args.has('time-limit') ? Number(args.get('time-limit')) * 1000 : undefined;
if (timeLimitMs !== undefined && !(timeLimitMs >= 0 && Number.isFinite(timeLimitMs))) {
  throw new Error(`--time-limit must be a number of seconds of at least 0, got '${args.get('time-limit')}'`);
}
const scenarios = loadScenarios().filter((scenario) => !args.has('only') || scenario.id === args.get('only'));
if (scenarios.length === 0) throw new Error(`No scenario matches '${args.get('only')}'`);

for (const configuration of configurations) {
  const results = readResults(configuration.id);
  for (const scenario of scenarios) {
    const fingerprint = fingerprintOf(configuration, scenario);
    const stored = results.records.find((record) => record.scenarioId === scenario.id);
    if (stored?.fingerprint === fingerprint && stored.proven && !args.has('force')) {
      console.log(`[${configuration.id}] ${scenario.id}: up to date`);
      continue;
    }

    const problem = buildProblem(scenario.request);
    const response = runOptimization(scenario.request, configuration.enableUpgrades, configuration.convert1Star, configuration.bonusMode);
    const seedPlan = planFromResponse(problem, response) ?? undefined;

    const started = Date.now();
    const solved = solveConfiguration(configuration, problem, { timeLimitMs, seedPlan });
    const solveSeconds = (Date.now() - started) / 1000;
    if (solved.evaluation.errors.length > 0)
      throw new Error(`${scenario.id}: solver produced an invalid plan: ${solved.evaluation.errors.join('; ')}`);

    const record = {
      scenarioId: scenario.id,
      fingerprint,
      proven: solved.proven,
      solveSeconds,
      optimum: {
        totals: solved.evaluation.totals,
        plan: storePlan(problem, solved.plan),
      },
    };
    results.records = [...results.records.filter((existing) => existing.scenarioId !== scenario.id), record];
    writeResults(results);

    const app = seedPlan === undefined ? null : evaluatePlan(problem, seedPlan);
    console.log(
      `[${configuration.id}] ${scenario.id}: ${solved.proven ? 'proven' : 'NOT proven'} in ${solveSeconds.toFixed(1)}s (${solved.nodes} nodes), ` +
        `optimum ${JSON.stringify(solved.evaluation.totals)}, app ${app === null ? 'n/a' : JSON.stringify(app.totals)}`,
    );
  }
}
