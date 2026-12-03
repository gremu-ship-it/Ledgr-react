/**
 * Exact integer minor-unit (cent) arithmetic and Hamilton largest-remainder
 * allocation helpers for healthcare billing, split claims, and commissions.
 */

const DECIMAL_RE = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

/**
 * Convert a decimal monetary value (or numeric string) to integer minor units
 * (1/100ths) using half-away-from-zero rounding without IEEE-754 float drift
 * (e.g. `19.99` -> `1999`, `1.005` -> `101`).
 */
export function toMinorUnits(value: unknown): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    return parseDecimalToMinorUnits(value.toString());
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    return parseDecimalToMinorUnits(trimmed);
  }
  const coerced = Number(value);
  if (!Number.isFinite(coerced)) return 0;
  return parseDecimalToMinorUnits(coerced.toString());
}

function parseDecimalToMinorUnits(raw: string): number {
  const match = DECIMAL_RE.exec(raw.trim());
  if (!match) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return 0;
    const rounded = Math.round((num + Math.sign(num) * Number.EPSILON) * 100);
    return rounded === 0 ? 0 : rounded;
  }

  const sign = match[1] === '-' ? -1 : 1;
  const intPart = match[2] ?? '';
  const fracPart = match[3] ?? match[4] ?? '';
  const exp = match[5] ? Number.parseInt(match[5], 10) : 0;

  const digits = `${intPart}${fracPart}`.replace(/^0+/, '') || '0';
  if (digits === '0') return 0;

  // Target scale is +2 decimal places (minor units = value * 10^2).
  const shift = 2 + exp - fracPart.length;

  let result: number;
  if (shift >= 0) {
    const padded = digits + '0'.repeat(shift);
    result = Number(padded);
  } else {
    const cut = digits.length + shift;
    if (cut < 0) {
      result = 0;
    } else if (cut === 0) {
      const nextDigit = Number(digits[0] ?? '0');
      result = nextDigit >= 5 ? 1 : 0;
    } else {
      const kept = Number(digits.slice(0, cut));
      const nextDigit = Number(digits[cut] ?? '0');
      result = nextDigit >= 5 ? kept + 1 : kept;
    }
  }

  if (!Number.isFinite(result) || result === 0) return 0;
  return sign * result;
}

/** Convert integer minor units back to a 2-decimal currency number. */
export function fromMinorUnits(minor: number): number {
  if (!Number.isFinite(minor)) return 0;
  const rounded = Math.round(minor);
  if (rounded === 0) return 0;
  return rounded / 100;
}

/** Round any monetary value to exact 2-decimal minor-unit precision. */
export function roundMoney(value: number): number {
  return fromMinorUnits(toMinorUnits(value));
}

/** Sum integer minor units exactly. */
export function sumMinorUnits(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    if (Number.isFinite(v)) total += Math.trunc(v);
  }
  return total === 0 ? 0 : total;
}

/**
 * Compute `roundHalfUp(amountMinor * percent / 100)` using exact BigInt
 * scaled-integer math (percent scaled to 1e-4 precision, i.e. 1e6 total divisor).
 */
export function percentOfMinorUnits(amountMinor: number, percent: number): number {
  if (!Number.isFinite(amountMinor) || !Number.isFinite(percent)) return 0;
  const intAmount = Math.round(amountMinor);
  if (intAmount === 0 || percent === 0) return 0;

  const sign = (intAmount < 0 ? -1 : 1) * (percent < 0 ? -1 : 1);
  const absAmount = BigInt(Math.abs(intAmount));
  // Support fractional percentages down to 0.0001% cleanly without float drift.
  const scaledPercent = BigInt(Math.round(Math.abs(percent) * 10_000));
  const numerator = absAmount * scaledPercent;
  const divisor = 1_000_000n;
  const quotient = numerator / divisor;
  const remainder = numerator % divisor;
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const result = sign * Number(rounded);
  return result === 0 ? 0 : result;
}

/**
 * Allocate `targetMinor` (>= 0) proportionally across `weightsMinor` using
 * Hamilton's largest-remainder method in exact BigInt arithmetic.
 *
 * When `maxBoundsMinor` is supplied, any item capped by its upper bound spills
 * its excess iteratively to remaining uncapped items so that:
 *   - `0 <= allocated[i] <= maxBoundsMinor[i]`
 *   - `sum(allocated) === min(targetMinor, sum(maxBoundsMinor))`
 */
export function allocateLargestRemainderMinorUnits(
  targetMinor: number,
  weightsMinor: readonly number[],
  maxBoundsMinor?: readonly number[],
): number[] {
  const n = weightsMinor.length;
  if (n === 0) return [];

  const allocated = new Array<number>(n).fill(0);
  let remainingTarget = Math.max(0, Math.round(targetMinor));
  if (remainingTarget === 0) return allocated;

  const caps = maxBoundsMinor
    ? maxBoundsMinor.map((b) => Math.max(0, Math.round(b)))
    : null;

  if (caps) {
    const totalCap = caps.reduce((acc, c) => acc + c, 0);
    if (remainingTarget >= totalCap) {
      return [...caps];
    }
  }

  const eligible = new Array<boolean>(n).fill(true);
  const effectiveWeights = weightsMinor.map((w) => Math.max(0, Math.round(w)));

  while (remainingTarget > 0) {
    let activeWeightSum = 0n;
    const activeIndices: number[] = [];

    for (let i = 0; i < n; i += 1) {
      if (!eligible[i]) continue;
      if (caps && allocated[i] >= caps[i]) {
        eligible[i] = false;
        continue;
      }
      activeIndices.push(i);
      activeWeightSum += BigInt(effectiveWeights[i]);
    }

    if (activeIndices.length === 0) break;

    // If all remaining eligible items have 0 weight, fall back to uniform weights
    // across uncapped active items so remainingTarget can still be distributed.
    const useUniform = activeWeightSum === 0n;
    const denominator = useUniform ? BigInt(activeIndices.length) : activeWeightSum;
    const bigTarget = BigInt(remainingTarget);

    const floors = new Map<number, number>();
    const remainders: Array<{ index: number; rem: bigint }> = [];
    let distributed = 0;

    for (const idx of activeIndices) {
      const weight = useUniform ? 1n : BigInt(effectiveWeights[idx]);
      const product = bigTarget * weight;
      const base = Number(product / denominator);
      const rem = product % denominator;
      floors.set(idx, base);
      remainders.push({ index: idx, rem });
      distributed += base;
    }

    // Sort descending by remainder, preserving earlier index on tie.
    remainders.sort((a, b) => {
      if (b.rem > a.rem) return 1;
      if (b.rem < a.rem) return -1;
      return a.index - b.index;
    });

    const leftover = remainingTarget - distributed;
    for (let k = 0; k < leftover && k < remainders.length; k += 1) {
      const idx = remainders[k].index;
      floors.set(idx, (floors.get(idx) ?? 0) + 1);
    }

    let spilled = false;
    let roundAdded = 0;
    for (const idx of activeIndices) {
      const delta = floors.get(idx) ?? 0;
      if (caps && allocated[idx] + delta > caps[idx]) {
        const room = caps[idx] - allocated[idx];
        allocated[idx] += room;
        roundAdded += room;
        eligible[idx] = false;
        spilled = true;
      } else {
        allocated[idx] += delta;
        roundAdded += delta;
      }
    }

    remainingTarget -= roundAdded;
    if (!spilled || roundAdded === 0) break;
  }

  return allocated;
}
