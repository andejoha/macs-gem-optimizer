import { describe, expect, it } from 'vitest';
import { scoreTotals, socketsObjective } from '../../benchmark/objectives';

describe('socketsObjective', () => {
  it('ranks surplus above resonance above bonuses', () => {
    const score = (surplus: number, resonance: number, bonuses: number) => scoreTotals(socketsObjective, { surplus, resonance, bonuses });

    expect(score(1, 0, 0)).toBeGreaterThan(score(0, 5_000, 99));
    expect(score(0, 1, 0)).toBeGreaterThan(score(0, 0, 99));
  });

  it('ranks the largest resonance a setup can reach', () => {
    // Eight rank-10 five-star main gems with 24 two-star and 16 five-star rank-10 gems socketed.
    const maximum = { surplus: 0, resonance: 10_240, bonuses: 40 };

    expect(() => scoreTotals(socketsObjective, maximum)).not.toThrow();
    expect(scoreTotals(socketsObjective, { ...maximum, surplus: 1, resonance: 0, bonuses: 0 })).toBeGreaterThan(
      scoreTotals(socketsObjective, maximum),
    );
  });

  it('refuses totals it cannot rank exactly', () => {
    expect(() => scoreTotals(socketsObjective, { surplus: 0, resonance: 1_000_000, bonuses: 0 })).toThrow(/range/);
  });
});
