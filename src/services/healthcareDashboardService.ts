import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { getWardsAndBeds } from '@/services/inpatientService';
import { getBatchExpiryStatus, listMedicationBatches } from '@/services/pharmacyService';
import { listInsuranceClaims } from '@/services/insuranceService';
import type { AcuityLevel } from '@/types/healthcare';
import type { VisitStage } from '@/services/healthcareService';

const db = supabase as unknown as SupabaseClient;

export type HealthcareDashboardWindow = 7 | 30 | 90;

export interface HealthcareStageMetric {
  stage: VisitStage;
  count: number;
}

export interface HealthcareAcuityMetric {
  acuity: AcuityLevel;
  count: number;
}

export interface HealthcareDailyEncounterPoint {
  date: string;
  label: string;
  outpatient: number;
  telemedicine: number;
  emergency: number;
  followUp: number;
  total: number;
}

export interface HealthcareWardOccupancyRow {
  id: string;
  name: string;
  wardType: string;
  totalBeds: number;
  occupiedBeds: number;
  availableBeds: number;
  cleaningBeds: number;
  maintenanceBeds: number;
  occupancyPct: number;
}

export interface HealthcarePayerMetricRow {
  providerName: string;
  claimsCount: number;
  claimedAmount: number;
  approvedAmount: number;
  disallowedAmount: number;
  rejectedCount: number;
  rejectionRatePct: number;
}

export interface HealthcareAlertItem {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  kind: 'triage' | 'lab' | 'pharmacy' | 'insurance' | 'commission';
  title: string;
  detail: string;
  href: string;
}

export interface HealthcarePlatformDashboardData {
  generatedAt: string;
  windowDays: HealthcareDashboardWindow;
  queue: {
    activeTotal: number;
    byStage: HealthcareStageMetric[];
    byAcuity: HealthcareAcuityMetric[];
    emergencyCount: number;
    urgentCount: number;
    avgTriageWaitMins: number;
    avgTurnaroundMins: number;
    encountersInWindow: number;
    completedInWindow: number;
  };
  dailyEncounters: HealthcareDailyEncounterPoint[];
  appointmentsToday: {
    total: number;
    scheduled: number;
    confirmed: number;
    checkedIn: number;
    completed: number;
    noShow: number;
  };
  inpatient: {
    totalWards: number;
    totalBeds: number;
    occupiedBeds: number;
    availableBeds: number;
    cleaningBeds: number;
    occupancyPct: number;
    activeAdmissions: number;
    wards: HealthcareWardOccupancyRow[];
  };
  diagnostics: {
    openLabOrders: number;
    criticalLabItems: number;
    abnormalLabItems: number;
    openRadiologyOrders: number;
  };
  pharmacy: {
    pendingPrescriptions: number;
    totalStockValue: number;
    expiringStockValue: number;
    expiringBatchCount: number;
    expiredBatchCount: number;
    lowStockBatchCount: number;
  };
  claims: {
    totalClaims: number;
    openClaimsCount: number;
    openClaimsAmount: number;
    totalClaimed: number;
    totalApproved: number;
    totalDisallowed: number;
    rejectedCount: number;
    byPayer: HealthcarePayerMetricRow[];
  };
  commissions: {
    pendingAmount: number;
    settledAmount: number;
    pendingCount: number;
    consultationAmount: number;
    labAmount: number;
    radiologyAmount: number;
    procedureAmount: number;
    accommodationAmount: number;
  };
  topDiagnoses: Array<{ label: string; count: number }>;
  alerts: HealthcareAlertItem[];
}

const ACTIVE_STAGES: VisitStage[] = [
  'registered',
  'triaged',
  'with_doctor',
  'in_lab',
  'in_radiology',
  'in_diagnostics',
  'results_review',
  'at_pharmacy',
  'in_billing',
];

const ACUITY_ORDER: AcuityLevel[] = ['emergency', 'urgent', 'priority', 'routine'];

function toNum(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dateKeyDaysAgo(daysAgo: number, now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function formatShortDay(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export async function getHealthcarePlatformDashboard(
  businessId: string,
  windowDays: HealthcareDashboardWindow = 30,
  now = new Date(),
): Promise<HealthcarePlatformDashboardData> {
  const today = now.toISOString().slice(0, 10);
  const cutoffDate = dateKeyDaysAgo(windowDays - 1, now);

  const [
    visitsRes,
    apptsRes,
    wardsResult,
    admissionsRes,
    labOrdersRes,
    radiologyOrdersRes,
    prescriptionsRes,
    batchesResult,
    claimsResult,
    commissionsRes,
    consultsRes,
  ] = await Promise.all([
    db
      .from('patient_visits')
      .select('id, stage, acuity_level, visit_type, visit_date, created_at, triaged_at, completed_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(500),
    db
      .from('healthcare_appointments')
      .select('id, status, appointment_date')
      .eq('business_id', businessId)
      .eq('appointment_date', today),
    getWardsAndBeds(businessId).catch(() => []),
    db
      .from('patient_admissions')
      .select('id, status')
      .eq('business_id', businessId)
      .eq('status', 'admitted'),
    db
      .from('lab_orders')
      .select('id, status, items:lab_order_items(result_status)')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
    db
      .from('radiology_orders')
      .select('id, status')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
    db
      .from('prescriptions')
      .select('id, status')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
    listMedicationBatches(businessId).catch(() => []),
    listInsuranceClaims(businessId).catch(() => []),
    db
      .from('doctor_fee_earnings')
      .select('status, net_doctor_fee, consultation_amount, lab_amount, radiology_amount, procedure_amount, accommodation_amount')
      .eq('business_id', businessId)
      .limit(300),
    db
      .from('clinical_consultations')
      .select('icd10_code, diagnosis, created_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
  ]);

  // ── 1. Queue & Encounters ────────────────────────────────────────────────
  const visits = (visitsRes.data ?? []) as Array<{
    id: string;
    stage: VisitStage;
    acuity_level?: AcuityLevel | null;
    visit_type?: string | null;
    visit_date?: string | null;
    created_at?: string | null;
    triaged_at?: string | null;
    completed_at?: string | null;
  }>;

  const activeVisits = visits.filter(
    (v) => v.stage !== 'completed' && v.stage !== 'cancelled' && v.stage !== 'admitted',
  );
  const stageCounts = new Map<VisitStage, number>(ACTIVE_STAGES.map((s) => [s, 0]));
  const acuityCounts = new Map<AcuityLevel, number>(ACUITY_ORDER.map((a) => [a, 0]));
  for (const v of activeVisits) {
    if (stageCounts.has(v.stage)) {
      stageCounts.set(v.stage, (stageCounts.get(v.stage) ?? 0) + 1);
    }
    const acuity = (v.acuity_level ?? 'routine') as AcuityLevel;
    acuityCounts.set(acuity, (acuityCounts.get(acuity) ?? 0) + 1);
  }

  const windowVisits = visits.filter((v) => {
    const day = (v.visit_date ?? v.created_at ?? '').slice(0, 10);
    return day >= cutoffDate;
  });

  const triageWaits: number[] = [];
  const turnarounds: number[] = [];
  for (const v of windowVisits) {
    if (v.created_at && v.triaged_at) {
      const mins = (new Date(v.triaged_at).getTime() - new Date(v.created_at).getTime()) / 60_000;
      if (mins >= 0 && mins < 1440) triageWaits.push(mins);
    }
    if (v.created_at && v.completed_at) {
      const mins = (new Date(v.completed_at).getTime() - new Date(v.created_at).getTime()) / 60_000;
      if (mins >= 0 && mins < 10_080) turnarounds.push(mins);
    }
  }

  const dailyBuckets = new Map<string, HealthcareDailyEncounterPoint>();
  const chartDays = windowDays <= 7 ? 7 : windowDays <= 30 ? 14 : 15;
  for (let i = chartDays - 1; i >= 0; i -= 1) {
    const d = dateKeyDaysAgo(i, now);
    dailyBuckets.set(d, {
      date: d,
      label: formatShortDay(d),
      outpatient: 0,
      telemedicine: 0,
      emergency: 0,
      followUp: 0,
      total: 0,
    });
  }
  for (const v of windowVisits) {
    const d = (v.visit_date ?? v.created_at ?? '').slice(0, 10);
    const bucket = dailyBuckets.get(d);
    if (!bucket) continue;
    if (v.visit_type === 'telemedicine') bucket.telemedicine += 1;
    else if (v.visit_type === 'emergency') bucket.emergency += 1;
    else if (v.visit_type === 'follow_up') bucket.followUp += 1;
    else bucket.outpatient += 1;
    bucket.total += 1;
  }

  // ── 2. Appointments Today ────────────────────────────────────────────────
  const appts = (apptsRes.data ?? []) as Array<{ status?: string | null }>;
  const appointmentsToday = {
    total: appts.length,
    scheduled: appts.filter((a) => a.status === 'scheduled').length,
    confirmed: appts.filter((a) => a.status === 'confirmed').length,
    checkedIn: appts.filter((a) => a.status === 'checked_in').length,
    completed: appts.filter((a) => a.status === 'completed').length,
    noShow: appts.filter((a) => a.status === 'no_show').length,
  };

  // ── 3. Wards & Beds ──────────────────────────────────────────────────────
  const wardRows: HealthcareWardOccupancyRow[] = wardsResult.map((w) => {
    const beds = w.beds ?? [];
    const occupiedBeds = beds.filter((b) => b.status === 'occupied').length;
    const availableBeds = beds.filter((b) => b.status === 'available').length;
    const cleaningBeds = beds.filter((b) => b.status === 'cleaning').length;
    const maintenanceBeds = beds.filter((b) => b.status === 'maintenance').length;
    const totalBeds = beds.length;
    return {
      id: w.id,
      name: w.name,
      wardType: w.ward_type,
      totalBeds,
      occupiedBeds,
      availableBeds,
      cleaningBeds,
      maintenanceBeds,
      occupancyPct: totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0,
    };
  });
  const totalBeds = wardRows.reduce((s, w) => s + w.totalBeds, 0);
  const occupiedBeds = wardRows.reduce((s, w) => s + w.occupiedBeds, 0);
  const availableBeds = wardRows.reduce((s, w) => s + w.availableBeds, 0);
  const cleaningBeds = wardRows.reduce((s, w) => s + w.cleaningBeds, 0);

  // ── 4. Diagnostics ───────────────────────────────────────────────────────
  const labOrders = (labOrdersRes.data ?? []) as Array<{
    status: string;
    items?: Array<{ result_status?: string | null }> | null;
  }>;
  const openLabOrders = labOrders.filter(
    (o) => o.status === 'ordered' || o.status === 'sample_collected',
  ).length;
  let criticalLabItems = 0;
  let abnormalLabItems = 0;
  for (const order of labOrders) {
    for (const item of order.items ?? []) {
      if (item.result_status === 'critical') criticalLabItems += 1;
      else if (item.result_status === 'abnormal') abnormalLabItems += 1;
    }
  }
  const radOrders = (radiologyOrdersRes.data ?? []) as Array<{ status: string }>;
  const openRadiologyOrders = radOrders.filter(
    (o) => o.status !== 'completed' && o.status !== 'cancelled',
  ).length;

  // ── 5. Pharmacy ──────────────────────────────────────────────────────────
  const prescriptions = (prescriptionsRes.data ?? []) as Array<{ status: string }>;
  const pendingPrescriptions = prescriptions.filter(
    (p) => p.status === 'pending' || p.status === 'partially_dispensed',
  ).length;

  let totalStockValue = 0;
  let expiringStockValue = 0;
  let expiringBatchCount = 0;
  let expiredBatchCount = 0;
  let lowStockBatchCount = 0;
  for (const batch of batchesResult) {
    const qty = toNum(batch.quantity_on_hand);
    if (qty <= 0) continue;
    const status = getBatchExpiryStatus(batch, 60, now);
    const val = qty * toNum(batch.unit_cost);
    if (status === 'expired') {
      expiredBatchCount += 1;
    } else {
      totalStockValue += val;
      if (status === 'near_expiry') {
        expiringBatchCount += 1;
        expiringStockValue += val;
      }
      if (qty <= 10) lowStockBatchCount += 1;
    }
  }

  // ── 6. HMO Claims ────────────────────────────────────────────────────────
  const payerMap = new Map<string, HealthcarePayerMetricRow>();
  let openClaimsCount = 0;
  let openClaimsAmount = 0;
  let totalClaimed = 0;
  let totalApproved = 0;
  let totalDisallowed = 0;
  let rejectedCount = 0;

  for (const claim of claimsResult) {
    const claimed = toNum(claim.insurer_claim_amount);
    const approved = toNum(claim.approved_amount);
    const disallowed = toNum(claim.disallowance_amount);
    totalClaimed += claimed;
    totalApproved += approved;
    totalDisallowed += disallowed;
    if (claim.status === 'rejected') rejectedCount += 1;
    if (
      claim.status === 'submitted' ||
      claim.status === 'under_review' ||
      claim.status === 'disputed' ||
      claim.status === 'draft'
    ) {
      openClaimsCount += 1;
      openClaimsAmount += claimed;
    }

    const providerName = claim.provider?.name ?? 'Unknown Payer';
    const row = payerMap.get(providerName) ?? {
      providerName,
      claimsCount: 0,
      claimedAmount: 0,
      approvedAmount: 0,
      disallowedAmount: 0,
      rejectedCount: 0,
      rejectionRatePct: 0,
    };
    row.claimsCount += 1;
    row.claimedAmount += claimed;
    row.approvedAmount += approved;
    row.disallowedAmount += disallowed;
    if (claim.status === 'rejected') row.rejectedCount += 1;
    row.rejectionRatePct =
      row.claimsCount > 0 ? Math.round((row.rejectedCount / row.claimsCount) * 100) : 0;
    payerMap.set(providerName, row);
  }

  // ── 7. Doctor Commissions ────────────────────────────────────────────────
  const commissionRows = (commissionsRes.data ?? []) as Array<{
    status?: string | null;
    net_doctor_fee?: number | null;
    consultation_amount?: number | null;
    lab_amount?: number | null;
    radiology_amount?: number | null;
    procedure_amount?: number | null;
    accommodation_amount?: number | null;
  }>;
  let pendingAmount = 0;
  let settledAmount = 0;
  let pendingCount = 0;
  let consultationAmount = 0;
  let labAmount = 0;
  let radiologyAmount = 0;
  let procedureAmount = 0;
  let accommodationAmount = 0;
  for (const r of commissionRows) {
    const fee = toNum(r.net_doctor_fee);
    if (r.status === 'settled') settledAmount += fee;
    else if (r.status === 'pending' || r.status === 'approved') {
      pendingAmount += fee;
      pendingCount += 1;
    }
    consultationAmount += toNum(r.consultation_amount);
    labAmount += toNum(r.lab_amount);
    radiologyAmount += toNum(r.radiology_amount);
    procedureAmount += toNum(r.procedure_amount);
    accommodationAmount += toNum(r.accommodation_amount);
  }

  // ── 8. Top Diagnoses ─────────────────────────────────────────────────────
  const diagCounts = new Map<string, number>();
  for (const c of (consultsRes.data ?? []) as Array<{
    icd10_code?: string | null;
    diagnosis?: string | null;
  }>) {
    const label = [c.icd10_code, c.diagnosis].filter(Boolean).join(' · ').trim();
    if (!label) continue;
    diagCounts.set(label, (diagCounts.get(label) ?? 0) + 1);
  }
  const topDiagnoses = [...diagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => ({ label, count }));

  // ── 9. Actionable Clinical & Financial Alerts ────────────────────────────
  const alerts: HealthcareAlertItem[] = [];
  const emergencyCount = acuityCounts.get('emergency') ?? 0;
  const urgentCount = acuityCounts.get('urgent') ?? 0;

  if (emergencyCount > 0) {
    alerts.push({
      id: 'alert-emergency-queue',
      severity: 'critical',
      kind: 'triage',
      title: `${emergencyCount} emergency case(s) in active queue`,
      detail: 'Immediate clinician & triage review required.',
      href: '/healthcare/triage',
    });
  }
  if (criticalLabItems > 0) {
    alerts.push({
      id: 'alert-critical-lab',
      severity: 'critical',
      kind: 'lab',
      title: `${criticalLabItems} critical lab result(s) recorded`,
      detail: 'Review flagged specimens and notify the attending clinician.',
      href: '/healthcare/lab',
    });
  }
  if (expiredBatchCount > 0 || expiringBatchCount > 0) {
    alerts.push({
      id: 'alert-pharmacy-expiry',
      severity: expiredBatchCount > 0 ? 'critical' : 'warning',
      kind: 'pharmacy',
      title: `${expiringBatchCount} near-expiry & ${expiredBatchCount} expired batch(es)`,
      detail: 'Quarantine expired stock and prioritise FEFO dispensation.',
      href: '/healthcare/pharmacy',
    });
  }
  if (openClaimsCount > 0) {
    alerts.push({
      id: 'alert-open-claims',
      severity: 'info',
      kind: 'insurance',
      title: `${openClaimsCount} open HMO claim(s) awaiting adjudication`,
      detail: 'Follow up with medical aid payers and record remittance settlements.',
      href: '/healthcare/insurance',
    });
  }
  if (pendingCount > 0) {
    alerts.push({
      id: 'alert-doctor-payouts',
      severity: 'info',
      kind: 'commission',
      title: `${pendingCount} accrued doctor fee item(s) ready for payout`,
      detail: 'Review clinician splits and generate payout vouchers.',
      href: '/healthcare/doctor-fees',
    });
  }

  return {
    generatedAt: now.toISOString(),
    windowDays,
    queue: {
      activeTotal: activeVisits.length,
      byStage: ACTIVE_STAGES.map((stage) => ({ stage, count: stageCounts.get(stage) ?? 0 })),
      byAcuity: ACUITY_ORDER.map((acuity) => ({ acuity, count: acuityCounts.get(acuity) ?? 0 })),
      emergencyCount,
      urgentCount,
      avgTriageWaitMins:
        triageWaits.length > 0
          ? Math.round(triageWaits.reduce((a, b) => a + b, 0) / triageWaits.length)
          : 0,
      avgTurnaroundMins:
        turnarounds.length > 0
          ? Math.round(turnarounds.reduce((a, b) => a + b, 0) / turnarounds.length)
          : 0,
      encountersInWindow: windowVisits.length,
      completedInWindow: windowVisits.filter((v) => v.stage === 'completed').length,
    },
    dailyEncounters: [...dailyBuckets.values()],
    appointmentsToday,
    inpatient: {
      totalWards: wardRows.length,
      totalBeds,
      occupiedBeds,
      availableBeds,
      cleaningBeds,
      occupancyPct: totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0,
      activeAdmissions: (admissionsRes.data ?? []).length,
      wards: wardRows,
    },
    diagnostics: {
      openLabOrders,
      criticalLabItems,
      abnormalLabItems,
      openRadiologyOrders,
    },
    pharmacy: {
      pendingPrescriptions,
      totalStockValue: Math.round(totalStockValue * 100) / 100,
      expiringStockValue: Math.round(expiringStockValue * 100) / 100,
      expiringBatchCount,
      expiredBatchCount,
      lowStockBatchCount,
    },
    claims: {
      totalClaims: claimsResult.length,
      openClaimsCount,
      openClaimsAmount: Math.round(openClaimsAmount * 100) / 100,
      totalClaimed: Math.round(totalClaimed * 100) / 100,
      totalApproved: Math.round(totalApproved * 100) / 100,
      totalDisallowed: Math.round(totalDisallowed * 100) / 100,
      rejectedCount,
      byPayer: [...payerMap.values()].sort((a, b) => b.claimedAmount - a.claimedAmount),
    },
    commissions: {
      pendingAmount: Math.round(pendingAmount * 100) / 100,
      settledAmount: Math.round(settledAmount * 100) / 100,
      pendingCount,
      consultationAmount: Math.round(consultationAmount * 100) / 100,
      labAmount: Math.round(labAmount * 100) / 100,
      radiologyAmount: Math.round(radiologyAmount * 100) / 100,
      procedureAmount: Math.round(procedureAmount * 100) / 100,
      accommodationAmount: Math.round(accommodationAmount * 100) / 100,
    },
    topDiagnoses,
    alerts,
  };
}
