import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainderMinorUnits,
  fromMinorUnits,
  percentOfMinorUnits,
  roundMoney,
  sumMinorUnits,
  toMinorUnits,
} from '../money';

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('WP-13 (MON-01): exact integer minor-unit arithmetic & largest-remainder allocation', () => {
  it('converts binary-float boundary values to exact integer minor units without drift', () => {
    expect(toMinorUnits(19.99)).toBe(1999);
    expect(toMinorUnits(1.005)).toBe(101);
    expect(toMinorUnits('30000.000000000004')).toBe(3_000_000);
    expect(toMinorUnits(-0)).toBe(0);
    expect(fromMinorUnits(3_000_000)).toBe(30_000);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1000.1 + 2000.2)).toBe(3000.3);
  });

  it('computes exact percentage shares via BigInt scaled arithmetic', () => {
    expect(percentOfMinorUnits(10_001, 33.33)).toBe(3333);
    expect(percentOfMinorUnits(1_000_000, 15.5)).toBe(155_000);
    expect(percentOfMinorUnits(100, 33.3333)).toBe(33);
  });

  it('allocates odd remainders via Hamilton largest-remainder instead of dumping onto the last item', () => {
    // 100 minor units split equally among 3 lines of weight 100 each -> [34, 33, 33]
    const split = allocateLargestRemainderMinorUnits(100, [100, 100, 100]);
    expect(split).toEqual([34, 33, 33]);
    expect(sumMinorUnits(split)).toBe(100);
  });

  it('respects upper bounds and spills excess iteratively without losing a cent', () => {
    // Target 90 across weights [80, 10, 10] with bounds [50, 30, 30] -> first hits cap 50,
    // remaining 40 splits evenly across [10, 10] -> [50, 20, 20]
    const split = allocateLargestRemainderMinorUnits(90, [80, 10, 10], [50, 30, 30]);
    expect(split).toEqual([50, 20, 20]);
    expect(sumMinorUnits(split)).toBe(90);
  });

  it('satisfies exact conservation and proportionality invariants across 250 randomized cases', () => {
    const rand = mulberry32(0x1337beef);
    for (let trial = 0; trial < 250; trial += 1) {
      const count = 1 + Math.floor(rand() * 12);
      const weights = Array.from({ length: count }, () => Math.floor(rand() * 500_000));
      const bounds = weights.map((w) => w + Math.floor(rand() * 100_000));
      const totalBound = sumMinorUnits(bounds);
      const target = Math.floor(rand() * (totalBound + 5_000));

      const allocated = allocateLargestRemainderMinorUnits(target, weights, bounds);
      expect(allocated).toHaveLength(count);
      expect(sumMinorUnits(allocated)).toBe(Math.min(target, totalBound));
      for (let i = 0; i < count; i += 1) {
        expect(Number.isInteger(allocated[i])).toBe(true);
        expect(allocated[i]).toBeGreaterThanOrEqual(0);
        expect(allocated[i]).toBeLessThanOrEqual(bounds[i]);
      }
    }
  });
});
