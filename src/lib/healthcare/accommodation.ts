import type {
  AccommodationCoverageLine,
  AccommodationCoveragePolicy,
  AccommodationCoverageResult,
  InpatientStayCharge,
} from '@/types/healthcare';
import {
  fromMinorUnits,
  percentOfMinorUnits,
  sumMinorUnits,
  toMinorUnits,
} from './money';

function clampPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/**
 * Split one bed stay between the payer and the patient.
 *
 * All calculations run in integer minor units (cents) so totals and line
 * shares tie out to the exact cent without IEEE-754 floating-point drift.
 */
export function calculateAccommodationCoverage(
  charges: readonly InpatientStayCharge[],
  policy: AccommodationCoveragePolicy = {},
): AccommodationCoverageResult {
  const copayPct = clampPercent(policy.copayPercent);
  const capMinor =
    typeof policy.dailyCap === 'number' && Number.isFinite(policy.dailyCap)
      ? Math.max(0, toMinorUnits(policy.dailyCap))
      : null;

  let totalChargeMinorSum = 0;
  let patientShareMinorSum = 0;
  let insurerShareMinorSum = 0;
  let upgradeDifferentialMinorSum = 0;

  const lines: AccommodationCoverageLine[] = charges.map((charge) => {
    const nights = Math.max(1, Math.ceil(charge.nights));
    const dailyRateMinor = Math.max(0, toMinorUnits(charge.dailyRate));
    const totalChargeMinor = Number.isFinite(charge.totalCharge)
      ? Math.max(0, toMinorUnits(charge.totalCharge))
      : nights * dailyRateMinor;

    const capApplies = capMinor !== null && capMinor < dailyRateMinor;
    const differenceMinor = capApplies ? (dailyRateMinor - capMinor) * nights : 0;
    const upgradeDifferentialMinor =
      capApplies && policy.roomUpgradeChargeToPatient !== false ? differenceMinor : 0;
    const coveredAmountMinor = capApplies
      ? Math.max(0, totalChargeMinor - differenceMinor)
      : totalChargeMinor;
    const coveredDailyRateMinor =
      nights > 0 ? Math.round(coveredAmountMinor / nights) : 0;
    const patientCopayMinor = percentOfMinorUnits(coveredAmountMinor, copayPct);
    const patientShareMinor = Math.min(
      totalChargeMinor,
      patientCopayMinor + upgradeDifferentialMinor,
    );
    const insurerShareMinor = totalChargeMinor - patientShareMinor;

    totalChargeMinorSum = sumMinorUnits([totalChargeMinorSum, totalChargeMinor]);
    patientShareMinorSum = sumMinorUnits([patientShareMinorSum, patientShareMinor]);
    insurerShareMinorSum = sumMinorUnits([insurerShareMinorSum, insurerShareMinor]);
    upgradeDifferentialMinorSum = sumMinorUnits([
      upgradeDifferentialMinorSum,
      upgradeDifferentialMinor,
    ]);

    return {
      ...charge,
      nights,
      totalCharge: fromMinorUnits(totalChargeMinor),
      coveredDailyRate: fromMinorUnits(coveredDailyRateMinor),
      coveredAmount: fromMinorUnits(coveredAmountMinor),
      upgradeDifferential: fromMinorUnits(upgradeDifferentialMinor),
      patientCopay: fromMinorUnits(patientCopayMinor),
      patientShare: fromMinorUnits(patientShareMinor),
      insurerShare: fromMinorUnits(insurerShareMinor),
    };
  });

  return {
    lines,
    totalCharge: fromMinorUnits(totalChargeMinorSum),
    patientShare: fromMinorUnits(patientShareMinorSum),
    insurerShare: fromMinorUnits(insurerShareMinorSum),
    upgradeDifferential: fromMinorUnits(upgradeDifferentialMinorSum),
  };
}
