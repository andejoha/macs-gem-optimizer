/** Minimal command line parsing shared by the benchmark scripts. */

/** Parses `--name value` and `--flag` arguments into a map; a flag without a value maps to 'true'. */
export function parseArguments(argv: readonly string[]): Map<string, string> {
  const parsed = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument '${argv[i]}'`);
    const name = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      parsed.set(name, 'true');
    } else {
      parsed.set(name, next);
      i++;
    }
  }
  return parsed;
}
