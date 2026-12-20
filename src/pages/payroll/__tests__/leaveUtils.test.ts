import { describe, expect, it } from 'vitest';
import { countBusinessDays, leaveErrorTranslation } from '../leaveUtils';

describe('countBusinessDays', () => {
  it('counts weekdays inclusively for a Monday-to-Friday leave range', () => {
    expect(countBusinessDays('2026-11-02', '2026-11-06')).toBe(5);
  });

  it('excludes weekend days and returns zero for invalid or reversed ranges', () => {
    expect(countBusinessDays('2026-11-06', '2026-11-09')).toBe(2);
    expect(countBusinessDays('2026-11-07', '2026-11-08')).toBe(0);
    expect(countBusinessDays('2026-02-30', '2026-03-01')).toBe(0);
    expect(countBusinessDays('2026-11-09', '2026-11-02')).toBe(0);
  });
});

describe('leaveErrorTranslation', () => {
  it('uses the server sentence for operator refusals on requests and accrual', () => {
    const refusal = Object.assign(new Error('Only active employees can accrue leave.'), { code: 'P0001' });
    expect(leaveErrorTranslation(refusal, 'request')).toEqual({
      key: 'payroll.leaveRequestRefused',
      values: { reason: 'Only active employees can accrue leave.' },
    });
    expect(leaveErrorTranslation(refusal, 'accrual')).toEqual({
      key: 'payroll.leaveAccrualRefused',
      values: { reason: 'Only active employees can accrue leave.' },
    });
  });

  it('keeps validation messages specific and hides unexpected database details behind a reference', () => {
    expect(leaveErrorTranslation(new Error('Insufficient leave balance. Available: 2 days.'), 'request'))
      .toEqual({ key: 'payroll.insufficientBalance' });
    expect(leaveErrorTranslation(new Error('End date must be on or after start date.'), 'request'))
      .toEqual({ key: 'payroll.invalidLeaveDates' });

    const failure = Object.assign(new Error('duplicate key value contains private row data'), { code: '23505' });
    const shown = leaveErrorTranslation(failure, 'request');
    expect(shown.key).toBe('payroll.leaveRequestFailedWithReference');
    expect(shown.values?.reference).toMatch(/^[A-Z0-9]{4,8}$/);
    expect(JSON.stringify(shown)).not.toContain('private row data');
  });
});
