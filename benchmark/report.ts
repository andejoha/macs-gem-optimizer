/**
 * CI report (`npm run benchmark`): runs the optimizer on every stored
 * scenario, compares its plan to the stored optimum, and prints a markdown
 * report. Accuracy never fails the run; the exit code is only non-zero when
 * there is nothing to compare against.
 *
 * Flags: --config <id>, --output <file> (also write the report there).
 */

import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { runOptimization } from '../src/core/api/runOptimization';
import { parseArguments } from './cli';
import { CONFIGURATIONS, type FeatureConfiguration, getConfiguration } from './configurations';
import { type PlanTotals, scoreTotals } from './objectives';
import { buildProblem, evaluatePlan, planFromResponse } from './problem';
import { fingerprintOf, type OptimumRecord, readResults } from './results';
import { loadScenarios, type Scenario } from './scenarios';

/** Marks the report so the pull request comment can be found and updated. */
export const REPORT_MARKER = '<!-- accuracy-report -->';

type Verdict = 'optimal' | 'surplus gap' | 'resonance gap' | 'bonus gap' | 'beats stored optimum' | 'invalid plan' | 'stale' | 'not solved';

interface Comparison {
  scenario: Scenario;
  verdict: Verdict;
  app: PlanTotals | null;
  best: PlanTotals | null;
  proven: boolean;
  milliseconds: number | null;
}

/** Runs the optimizer on one scenario and compares it to its stored optimum. */
function compare(configuration: FeatureConfiguration, scenario: Scenario, record: OptimumRecord | undefined): Comparison {
  if (record === undefined) return { scenario, verdict: 'not solved', app: null, best: null, proven: false, milliseconds: null };
  const best = record.optimum.totals;
  if (record.fingerprint !== fingerprintOf(configuration, scenario)) {
    return { scenario, verdict: 'stale', app: null, best, proven: record.proven, milliseconds: null };
  }

  const problem = buildProblem(scenario.request);
  const started = performance.now();
  const response = runOptimization(scenario.request, configuration.enableUpgrades, configuration.convert1Star, configuration.bonusMode);
  const milliseconds = performance.now() - started;

  const plan = planFromResponse(problem, response);
  const evaluation = plan === null ? null : evaluatePlan(problem, plan);
  if (evaluation === null || evaluation.errors.length > 0) {
    return { scenario, verdict: 'invalid plan', app: evaluation?.totals ?? null, best, proven: record.proven, milliseconds };
  }

  const app = evaluation.totals;
  const difference = scoreTotals(configuration.objective, app) - scoreTotals(configuration.objective, best);
  let verdict: Verdict = 'optimal';
  if (difference > 0) verdict = 'beats stored optimum';
  else if (difference < 0)
    verdict = app.surplus !== best.surplus ? 'surplus gap' : app.resonance !== best.resonance ? 'resonance gap' : 'bonus gap';
  return { scenario, verdict, app, best, proven: record.proven, milliseconds };
}

const format = (value: number) => value.toLocaleString('en-US');

/** `app / best` for one measure, or a dash when the optimizer was not run. */
const pair = (app: number | undefined, best: number | undefined) =>
  app === undefined || best === undefined ? '–' : `${format(app)} / ${format(best)}`;

/** Renders the section of one configuration. */
function renderConfiguration(configuration: FeatureConfiguration, comparisons: readonly Comparison[]): string {
  const compared = comparisons.filter((entry) => entry.app !== null && entry.best !== null);
  const count = (verdict: Verdict) => comparisons.filter((entry) => entry.verdict === verdict).length;
  const appSurplus = compared.reduce((sum, entry) => sum + entry.app!.surplus, 0);
  const bestSurplus = compared.reduce((sum, entry) => sum + entry.best!.surplus, 0);
  const worstGap = Math.max(0, ...compared.map((entry) => entry.best!.surplus - entry.app!.surplus));
  const captured = bestSurplus > 0 ? ` (${((appSurplus / bestSurplus) * 100).toFixed(1)}% of the best)` : '';

  const lines = [
    `### \`${configuration.id}\` – ${configuration.description}`,
    '',
    `- **Total surplus:** ${format(appSurplus)} for the app against ${format(bestSurplus)} for the best plans${captured}`,
    `- **Total surplus difference:** ${format(bestSurplus - appSurplus)} gem power over ${compared.length} scenarios, worst single scenario ${format(worstGap)}`,
    '',
    '| Scenario | Verdict | Surplus (app / best) | Resonance (app / best) | Bonuses (app / best) | App time |',
    '| --- | --- | ---: | ---: | ---: | ---: |',
    ...comparisons.map(
      (entry) =>
        `| ${entry.scenario.id} | ${entry.verdict}${entry.proven ? '' : ' (best not proven)'} | ${pair(entry.app?.surplus, entry.best?.surplus)} | ` +
        `${pair(entry.app?.resonance, entry.best?.resonance)} | ${pair(entry.app?.bonuses, entry.best?.bonuses)} | ` +
        `${entry.milliseconds === null ? '–' : `${entry.milliseconds.toFixed(0)} ms`} |`,
    ),
  ];

  const warnings: string[] = [];
  if (count('beats stored optimum') > 0)
    warnings.push(
      `${count('beats stored optimum')} scenario(s) where the app beats the stored optimum: the solver or the stored result is wrong.`,
    );
  if (count('invalid plan') > 0)
    warnings.push(`${count('invalid plan')} scenario(s) where the app's plan breaks the benchmark's rules (see \`benchmark/README.md\`).`);
  if (count('stale') > 0) warnings.push(`${count('stale')} scenario(s) have a stale optimum: re-run \`npm run benchmark:solve\`.`);
  if (count('not solved') > 0) warnings.push(`${count('not solved')} scenario(s) have no stored optimum: run \`npm run benchmark:solve\`.`);
  if (comparisons.some((entry) => !entry.proven && entry.verdict !== 'not solved'))
    warnings.push('Some stored optima are not proven (the solver hit its time limit).');
  if (warnings.length > 0) lines.push('', ...warnings.map((warning) => `> ⚠️ ${warning}`));
  return lines.join('\n');
}

const args = parseArguments(process.argv.slice(2));
const configurations = args.has('config') ? [getConfiguration(args.get('config')!)] : CONFIGURATIONS;
const scenarios = loadScenarios();

const sections: string[] = [];
for (const configuration of configurations) {
  const results = readResults(configuration.id);
  if (results.records.length === 0) {
    if (args.has('config')) throw new Error(`No stored results for configuration '${configuration.id}'`);
    continue;
  }
  const comparisons = scenarios.map((scenario) =>
    compare(
      configuration,
      scenario,
      results.records.find((record) => record.scenarioId === scenario.id),
    ),
  );
  sections.push(renderConfiguration(configuration, comparisons));
}
if (sections.length === 0) throw new Error('No stored results found; run `npm run benchmark:solve` first');

const report = [
  REPORT_MARKER,
  '## Optimizer accuracy',
  '',
  'How close the optimizer gets to the proven best plan. Plans rank by surplus gem power, then resonance, then activated bonuses. This report is informational and never fails the build.',
  '',
  sections.join('\n\n'),
  '',
].join('\n');

console.log(report);
if (args.has('output')) writeFileSync(args.get('output')!, report);
