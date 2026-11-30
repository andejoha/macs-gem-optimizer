/** Writes the generated benchmark scenarios (`npm run benchmark:generate`). */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { GENERATED_SCENARIOS_PATH, generateScenarios } from './scenarios';

const SEED = 20260127;

mkdirSync(dirname(GENERATED_SCENARIOS_PATH), { recursive: true });
const scenarios = generateScenarios(SEED);
writeFileSync(GENERATED_SCENARIOS_PATH, `${JSON.stringify(scenarios, null, 2)}\n`);
console.log(`Wrote ${scenarios.length} scenarios to ${GENERATED_SCENARIOS_PATH}`);
