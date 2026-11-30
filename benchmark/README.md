# Accuracy benchmark

Measures how close the optimizer gets to the best possible plan. It is informational: CI reports the
result on every run and never fails because of a gap.

- `npm run benchmark:solve` (offline, slow): finds the **proven optimum** of every scenario by pruned
  exhaustive search and stores it in `results/<configuration>.json`. Commit the result.
- `npm run benchmark` (fast, CI): runs the optimizer on the same scenarios, compares it to the stored
  optimum, and prints a markdown report. CI adds it to the run summary and to a pull request comment.
- `npm run benchmark:generate`: rewrites `scenarios/generated.json` from the seeded generator. Only
  needed when the generator changes; every optimum then needs solving again.

## What counts as best

Plans rank by surplus gem power first, then total resonance, then activated bonuses. Every unlocked
socket must be filled while a compatible copy remains, because that is what the optimizer does with
sockets that add no needed power (see `docs/SPEC.md`, "Resonance"). Evaluation in `problem.ts` uses
only the game rules, not the optimizer's pipeline.

## Solving

`npm run benchmark:solve -- [--config <id>] [--only <scenario id>] [--time-limit <seconds>] [--force]`

- Results are saved after every scenario, so a long run can be stopped and continued.
- A scenario is skipped when its stored result is proven and its fingerprint still matches. The
  fingerprint covers the request, the game data and the solver version; when it changes, the report
  shows the result as stale.
- With `--time-limit`, a search that does not finish stores the best plan found and marks it as not
  proven. Solve it again without a limit to prove it.

## Scenarios

- `scenarios/generated.json`: seeded random setups of three sizes.
- `scenarios/real/*.txt`: real setups. Put one export code from the app's import/export dialog in each
  file; the file name becomes the scenario id (`real-<name>`). Then run `npm run benchmark:solve`.

## Feature configurations

A configuration is one combination of the optimizer's player settings (`configurations.ts`). Today
only `sockets` exists: no upgrades, no rank-1 conversion, bonus mode `off`. Each configuration has its
own objective, solver version and results file, so adding upgrades, conversion or a bonus mode means
adding a configuration and a branch in `solver/solveConfiguration.ts` that builds on `solveSockets`,
without touching the stored `sockets` results.
