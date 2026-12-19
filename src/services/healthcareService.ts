/**
 * healthcareService.ts
 *
 * Data access for the Healthcare & Clinic Management vertical (Phase 1).
 *
 * The vertical is Enterprise-only and is only reachable when the business has
 * HEALTHCARE in `operating_models`; the database enforces tenant isolation and
 * role-aware write authority through RLS (see migration
 * 20261229000000_healthcare_clinic_foundation.sql). This module never trusts a
 * caller-supplied business boundary: every read and write is scoped to the
 * business the UI passes in, and child rows are always created under the
 * parent record that was read back from the database.
 *
 * Pure helpers (MRN formatting, BMI, allergy warnings, bill totals) live here
 * too so they can be unit-tested without a database.
 */

import { supabase } from '@/lib/supabase';
import { getAssignedHealthcareBranchId } from '@/services/healthcareBranch';
import { buildTelemedicineRoomUrl } from '@/services/telemedicineService';
import { repos } from '@/lib/repositories';
import { deriveClientKey, isUuid } from '@/lib/clientKeys';
import type { Database, InsertDto, UpdateDto } from '@/dal/types/database';
import { Constants } from '@/dal/types/database.generated';
import { createInvoiceReceivableEntry } from '@/services/journalService';
import { newSaveClientKey } from '@/services/quickSaveService';
import { normalizeClaim } from '@/services/insuranceService';
import {
  getVisitBedStayCharges,
  toAccommodationBillItems,
} from '@/services/inpatientService';
import { fromMinorUnits, sumMinorUnits, toMinorUnits } from '@/lib/healthcare/money';
import {
  applyHealthcareBillTaxes,
  DEFAULT_HEALTHCARE_TAX_POLICY,
  normaliseHealthcareTaxMode,
  type HealthcareTaxPolicy,
} from '@/lib/healthcare/tax';
import type { TaxRatePeriod } from '@/lib/tax/taxConfiguration';
import type {
  AcuityLevel,
  DrugInteractionWarning,
  InsuranceClaim,
  InpatientAccommodationBillItem,
  TelemedicineStatus,
  VitalRedFlag,
} from '@/types/healthcare';

/** Typed Supabase client (`Database` schema generated from migrations). */
const db = supabase;

/** Standard walk-in consultation fee (functional currency, VAT exempt). */
export const CONSULTATION_FEE = 15_000;

/** Medical services are VAT exempt in this workflow. */
export const MEDICAL_TAX_RATE = 0;

export type VisitType =
  | 'outpatient'
  | 'emergency'
  | 'follow_up'
  | 'routine_checkup'
  | 'in_person'
  | 'telemedicine'
  | 'home_visit';
export type VisitStage =
  | 'registered'
  | 'triaged'
  | 'with_doctor'
  | 'in_lab'
  | 'in_radiology'
  | 'in_diagnostics'
  | 'results_review'
  | 'at_pharmacy'
  | 'in_billing'
  | 'admitted'
  | 'completed'
  | 'cancelled';

export const ACTIVE_VISIT_STAGES: readonly VisitStage[] = [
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

/** Linear queue walk used by the one-tap "advance station" action. */
export const VISIT_STAGE_SEQUENCE: readonly VisitStage[] = [
  'registered',
  'triaged',
  'with_doctor',
  'in_lab',
  'in_radiology',
  'in_diagnostics',
  'results_review',
  'at_pharmacy',
  'in_billing',
  'admitted',
  'completed',
];

export type BillingType = 'cash' | 'insurance' | 'corporate';
export type BillingCategory =
  | 'consultation'
  | 'laboratory'
  | 'radiology'
  | 'pharmacy'
  | 'procedure'
  | 'accommodation';

export interface PatientRecord {
  id?: string;
  business_id: string;
  branch_id?: string | null;
  mrn: string;
  first_name: string;
  last_name: string;
  date_of_birth?: string | null;
  gender?: 'male' | 'female' | 'other' | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  national_id?: string | null;
  blood_group?: string | null;
  allergies?: string[] | null;
  chronic_conditions?: string[] | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  billing_type: BillingType;
  insurance_provider?: string | null;
  insurance_policy_number?: string | null;
  insurance_member_id?: string | null;
  status?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface PatientVisit {
  id?: string;
  business_id: string;
  branch_id?: string | null;
  patient_id: string;
  visit_number: string;
  visit_date: string;
  visit_type: VisitType;
  stage: VisitStage;
  attending_doctor_id?: string | null;
  systolic_bp?: number | null;
  diastolic_bp?: number | null;
  heart_rate?: number | null;
  temperature?: number | null;
  respiratory_rate?: number | null;
  oxygen_saturation?: number | null;
  weight_kg?: number | null;
  height_cm?: number | null;
  blood_sugar_mg_dl?: number | null;
  triage_notes?: string | null;
  triaged_at?: string | null;
  triaged_by?: string | null;
  queue_token?: string | null;
  acuity_level?: AcuityLevel | null;
  meeting_url?: string | null;
  telemedicine_status?: TelemedicineStatus | null;
  telemedicine_started_at?: string | null;
  telemedicine_ended_at?: string | null;
  telemedicine_notes?: string | null;
  has_pending_lab?: boolean | null;
  has_pending_radiology?: boolean | null;
  has_pending_procedure?: boolean | null;
  results_ready_for_review?: boolean | null;
  results_ready_at?: string | null;
  completed_at?: string | null;
  invoice_id?: string | null;
  copay_invoice_id?: string | null;
  created_at?: string;
  updated_at?: string;
  patient?: PatientRecord | null;
}

export interface ConsultationRecord {
  id?: string;
  business_id: string;
  branch_id?: string | null;
  visit_id: string;
  patient_id: string;
  doctor_id: string;
  chief_complaint: string;
  history_of_present_illness?: string | null;
  physical_examination?: string | null;
  diagnosis: string;
  icd10_code?: string | null;
  treatment_plan?: string | null;
  doctor_notes?: string | null;
  follow_up_date?: string | null;
  status?: 'draft' | 'signed';
  signed_at?: string | null;
  signed_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ConsultationAddendumRecord {
  id: string;
  business_id: string;
  branch_id?: string | null;
  consultation_id: string;
  visit_id: string;
  patient_id: string;
  author_id: string;
  reason?: string | null;
  addendum_text: string;
  created_at: string;
}

export interface ConsultationAddendumInput {
  businessId: string;
  consultationId: string;
  visitId: string;
  patientId: string;
  authorId: string;
  reason?: string | null;
  addendumText: string;
}

export interface PrescriptionItemInput {
  id?: string;
  product_id?: string | null;
  medication_name: string;
  dosage: string;
  frequency: string;
  duration_days: number;
  quantity: number;
  unit_price: number;
  instructions?: string | null;
  is_dispensed?: boolean;
}

export interface PrescriptionItemRecord extends PrescriptionItemInput {
  id: string;
  quantity_dispensed?: number | string | null;
  prescription_id: string;
  created_at?: string;
}

export interface PrescriptionRecord {
  id?: string;
  business_id: string;
  visit_id: string;
  patient_id: string;
  doctor_id: string;
  status: 'pending' | 'dispensed' | 'cancelled';
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
  items?: PrescriptionItemRecord[];
}

export interface LabOrderItemInput {
  id?: string;
  test_name: string;
  test_code?: string | null;
  unit_price: number;
  result_value?: string | null;
  reference_range?: string | null;
  result_status?: 'pending' | 'normal' | 'abnormal' | 'critical';
  technician_notes?: string | null;
  completed_at?: string | null;
}

export interface LabOrderItemRecord extends LabOrderItemInput {
  id: string;
  lab_order_id: string;
  created_at?: string;
}

export interface LabOrderRecord {
  id?: string;
  business_id: string;
  visit_id: string;
  patient_id: string;
  doctor_id: string;
  status: 'ordered' | 'sample_collected' | 'completed' | 'cancelled';
  clinical_indication?: string | null;
  created_at?: string;
  updated_at?: string;
  items?: LabOrderItemRecord[];
}

export interface BillItem {
  /** Stable source identifier for the healthcare-only billed-item ledger. */
  sourceKey?: string;
  description: string;
  category: BillingCategory;
  quantity: number;
  unitPrice: number;
  total: number;
  departmentId?: string | null;
  departmentName?: string | null;
  productId?: string | null;
  productTaxCode?: string | null;
  taxCode?: string;
  taxRate?: number;
  taxAmount?: number;
}

export interface PatientBillSummary {
  visitId: string;
  branchId?: string | null;
  invoiceId?: string | null;
  copayInvoiceId?: string | null;
  patientId?: string | null;
  patientName: string;
  mrn: string;
  billingType: string;
  insuranceProvider?: string | null;
  insurancePolicyNumber?: string | null;
  insuranceMemberId?: string | null;
  doctorId?: string | null;
  items: BillItem[];
  subtotal: number;
  tax: number;
  total: number;
}

export interface MedicationSearchResult {
  id: string;
  name: string;
  unit_price: number;
  strength?: string | null;
  dosage_form?: string | null;
  unit_of_measure?: string | null;
  available_stock?: number;
  nearest_expiry?: string | null;
  is_dispensable?: boolean;
}

export interface CreatedInvoice {
  invoiceId: string;
  invoiceNumber: string;
  total: number;
}

export interface AllergyWarning {
  allergen: string;
  medication: string;
  severity: 'high';
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** Money is rounded to cents so totals never drift by floating-point dust. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Parse a Postgres numeric that may arrive as a string. */
export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * Format the next document number for a prefix. `latest` is the highest
 * existing number (e.g. "PAT-2026-0007"); a missing or malformed value starts
 * the sequence at 1.
 */
export function nextSequenceNumber(
  prefix: string,
  latest: string | null | undefined,
  padding = 4,
): string {
  if (!latest || !latest.startsWith(prefix)) {
    return `${prefix}${String(1).padStart(padding, '0')}`;
  }
  const parsed = Number.parseInt(latest.slice(prefix.length), 10);
  const next = Number.isFinite(parsed) && parsed > 0 ? parsed + 1 : 1;
  return `${prefix}${String(next).padStart(padding, '0')}`;
}

/** MRN prefix for a calendar year, e.g. `PAT-2026-`. */
export function mrnPrefix(year: number): string {
  return `PAT-${year}-`;
}

/** Visit number prefix for a calendar year, e.g. `VST-2026-`. */
export function visitNumberPrefix(year: number): string {
  return `VST-${year}-`;
}

/** Formation rule for a new MRN: PAT-YYYY-XXXX. */
export function formatMrn(year: number, sequence: number): string {
  return `${mrnPrefix(year)}${String(Math.max(1, Math.trunc(sequence))).padStart(4, '0')}`;
}

/** Body-mass index rounded to one decimal, or null for unusable inputs. */
export function calculateBmi(
  weightKg: number | string | null | undefined,
  heightCm: number | string | null | undefined,
): number | null {
  const weight = toNumber(weightKg);
  const height = toNumber(heightCm);
  if (weight <= 0 || height <= 0) return null;
  const metres = height / 100;
  return Math.round((weight / (metres * metres)) * 10) / 10;
}

/**
 * Known cross-reactivity groups. A recorded allergy to one member warns on the
 * whole class, because "Penicillin" in the chart must flag Amoxicillin even
 * though the strings differ.
 */
const ALLERGY_CLASSES: readonly (readonly string[])[] = [
  ['penicillin', 'penicillins', 'amoxicillin', 'ampicillin', 'augmentin', 'co-amoxiclav', 'cloxacillin', 'flucloxacillin', 'piperacillin'],
  ['sulfa', 'sulfonamide', 'sulfonamides', 'cotrimoxazole', 'co-trimoxazole', 'sulfamethoxazole', 'sulfasalazine'],
  ['cephalosporin', 'cephalosporins', 'cephalexin', 'ceftriaxone', 'cefuroxime', 'cefixime', 'cefaclor'],
  ['nsaid', 'nsaids', 'ibuprofen', 'diclofenac', 'naproxen', 'meloxicam', 'piroxicam', 'indomethacin'],
  ['aspirin', 'acetylsalicylic acid'],
  ['opioid', 'opioids', 'codeine', 'morphine', 'tramadol', 'pethidine'],
  ['tetracycline', 'tetracyclines', 'doxycycline'],
  ['macrolide', 'macrolides', 'erythromycin', 'azithromycin', 'clarithromycin'],
  ['latex'],
];

function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function shareAllergyClass(allergen: string, medication: string): boolean {
  const allergenNorm = normalizeAllergen(allergen);
  const medicationNorm = normalizeAllergen(medication);
  return ALLERGY_CLASSES.some((group) => {
    const inGroup = (value: string) =>
      group.some((member) => value === member || value.includes(member) || member.includes(value));
    return inGroup(allergenNorm) && inGroup(medicationNorm);
  });
}

/**
 * Allergy safety check. Returns one warning per (allergen, medication) pair
 * that matches directly or through a cross-reactivity class.
 */
export function findAllergyWarnings(
  allergies: readonly string[] | null | undefined,
  medications: readonly string[] | null | undefined,
): AllergyWarning[] {
  const recorded = (allergies ?? []).map(normalizeAllergen).filter((value) => value.length >= 3);
  const prescribed = (medications ?? []).map((value) => value.trim()).filter(Boolean);
  if (recorded.length === 0 || prescribed.length === 0) return [];

  const warnings = new Map<string, AllergyWarning>();
  for (const allergen of recorded) {
    for (const medication of prescribed) {
      const medicationNorm = normalizeAllergen(medication);
      const directMatch = medicationNorm.includes(allergen) || allergen.includes(medicationNorm);
      if (!directMatch && !shareAllergyClass(allergen, medicationNorm)) continue;
      const key = `${allergen}|${medicationNorm}`;
      if (!warnings.has(key)) {
        warnings.set(key, { allergen, medication, severity: 'high' });
      }
    }
  }
  return [...warnings.values()];
}

/** Video-style red banner text for a set of warnings. */
export function describeAllergyWarnings(warnings: readonly AllergyWarning[]): string {
  if (warnings.length === 0) return '';
  return warnings
    .map((warning) => `${warning.medication} conflicts with recorded ${warning.allergen} allergy`)
    .join('; ');
}

const DRUG_INTERACTION_RULES: ReadonlyArray<{
  a: readonly string[];
  b: readonly string[];
  severity: 'major' | 'moderate';
  message: string;
}> = [
  {
    a: ['warfarin'],
    b: ['ibuprofen', 'diclofenac', 'naproxen', 'aspirin', 'ketorolac', 'celecoxib'],
    severity: 'major',
    message: 'Increased gastrointestinal and systemic bleeding risk when NSAIDs are combined with warfarin.',
  },
  {
    a: ['metformin'],
    b: ['ciprofloxacin', 'levofloxacin'],
    severity: 'moderate',
    message: 'Fluoroquinolones can disturb glycaemic control alongside metformin; monitor blood glucose.',
  },
  {
    a: ['enalapril', 'lisinopril', 'ramipril', 'captopril', 'losartan', 'valsartan'],
    b: ['spironolactone', 'potassium', 'ibuprofen', 'diclofenac', 'naproxen'],
    severity: 'major',
    message: 'Risk of hyperkalaemia or acute renal impairment when combining RAAS blockade with potassium-sparing agents or NSAIDs.',
  },
  {
    a: ['clarithromycin', 'erythromycin', 'azithromycin'],
    b: ['simvastatin', 'atorvastatin', 'amiodarone'],
    severity: 'major',
    message: 'CYP3A4 / QT prolongation risk; monitor ECG or consider an alternative antibiotic/statin.',
  },
  {
    a: ['glibenclamide', 'glimepiride', 'gliclazide'],
    b: ['fluconazole', 'cotrimoxazole', 'sulfamethoxazole', 'ciprofloxacin'],
    severity: 'major',
    message: 'Potentiated hypoglycaemia risk with sulfonylureas; check capillary glucose closely.',
  },
  {
    a: ['atenolol', 'propranolol', 'bisoprolol', 'metoprolol'],
    b: ['verapamil', 'diltiazem'],
    severity: 'major',
    message: 'Additive bradycardia and AV conduction block risk.',
  },
  {
    a: ['artemether', 'lumefantrine', 'coartem'],
    b: ['ciprofloxacin', 'halofantrine', 'ondansetron', 'fluconazole'],
    severity: 'moderate',
    message: 'Potential QT interval prolongation; monitor clinically.',
  },
];

/** Detect clinically notable drug-drug interactions among prescribed medications. */
export function findDrugInteractions(
  medications: ReadonlyArray<string | null | undefined>,
): DrugInteractionWarning[] {
  const cleaned = medications
    .map((m) => (m ?? '').trim())
    .filter((m) => m.length >= 2);
  if (cleaned.length < 2) return [];

  const warnings: DrugInteractionWarning[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < cleaned.length; i += 1) {
    for (let j = i + 1; j < cleaned.length; j += 1) {
      const nameA = cleaned[i];
      const nameB = cleaned[j];
      const normA = nameA.toLowerCase();
      const normB = nameB.toLowerCase();
      if (normA === normB) continue;

      for (const rule of DRUG_INTERACTION_RULES) {
        const matchAB =
          rule.a.some((kw) => normA.includes(kw)) && rule.b.some((kw) => normB.includes(kw));
        const matchBA =
          rule.a.some((kw) => normB.includes(kw)) && rule.b.some((kw) => normA.includes(kw));
        if (!matchAB && !matchBA) continue;
        const key = `${[normA, normB].sort().join('|')}|${rule.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        warnings.push({
          severity: rule.severity,
          pair: [nameA, nameB],
          message: rule.message,
        });
      }
    }
  }
  return warnings;
}

export interface PrescriptionSafetyOverrideInput {
  patientAllergies?: readonly string[] | null;
  allergyConfirmed?: boolean;
  interactionConfirmed?: boolean;
  overrideReason?: string | null;
}

export function assertPrescriptionSafetyConfirmed(
  medications: readonly string[],
  safety: PrescriptionSafetyOverrideInput,
): {
  allergyWarnings: AllergyWarning[];
  interactionWarnings: DrugInteractionWarning[];
  overrideSummary: string | null;
} {
  const allergyWarnings = findAllergyWarnings(safety.patientAllergies, medications);
  const interactionWarnings = findDrugInteractions(medications);

  if (allergyWarnings.length > 0 && !safety.allergyConfirmed) {
    throw new Error(
      `Allergy conflict detected (${describeAllergyWarnings(allergyWarnings)}). Explicit clinician acknowledgement and override reason are required before prescribing.`,
    );
  }
  if (interactionWarnings.length > 0 && !safety.interactionConfirmed) {
    throw new Error(
      `Drug interaction conflict detected (${interactionWarnings.map((w) => `${w.pair[0]} + ${w.pair[1]}`).join('; ')}). Explicit clinician acknowledgement and override reason are required before prescribing.`,
    );
  }
  const reason = safety.overrideReason?.trim() ?? '';
  if ((allergyWarnings.length > 0 || interactionWarnings.length > 0) && reason.length < 3) {
    throw new Error(
      'A clinical override justification is required when prescribing despite an allergy or drug interaction alert.',
    );
  }

  if (allergyWarnings.length === 0 && interactionWarnings.length === 0) {
    return { allergyWarnings, interactionWarnings, overrideSummary: null };
  }

  const flags = [
    ...allergyWarnings.map((w) => `Allergy: ${w.medication} vs ${w.allergen}`),
    ...interactionWarnings.map((w) => `Interaction: ${w.pair[0]} + ${w.pair[1]}`),
  ].join('; ');

  return {
    allergyWarnings,
    interactionWarnings,
    overrideSummary: `[Safety Override Confirmed] ${flags} — Reason: ${reason}`,
  };
}

/** Evaluate triage vital signs for automated clinical red flags & acuity suggestions. */
export function evaluateVitalRedFlags(vitals: {
  systolic_bp?: number | string | null;
  diastolic_bp?: number | string | null;
  heart_rate?: number | string | null;
  temperature?: number | string | null;
  respiratory_rate?: number | string | null;
  oxygen_saturation?: number | string | null;
}): { flags: VitalRedFlag[]; suggestedAcuity: AcuityLevel } {
  const flags: VitalRedFlag[] = [];
  const sbp = toNumber(vitals.systolic_bp, 0);
  const dbp = toNumber(vitals.diastolic_bp, 0);
  const hr = toNumber(vitals.heart_rate, 0);
  const temp = toNumber(vitals.temperature, 0);
  const rr = toNumber(vitals.respiratory_rate, 0);
  const spo2 = toNumber(vitals.oxygen_saturation, 0);

  if (spo2 > 0 && spo2 < 90) {
    flags.push({
      code: 'HYPOXIA_CRITICAL',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.criticalHypoxia',
      value: `${spo2}%`,
      suggestedAcuity: 'emergency',
    });
  } else if (spo2 > 0 && spo2 < 94) {
    flags.push({
      code: 'HYPOXIA_WARNING',
      severity: 'warning',
      labelKey: 'healthcare.triage.redFlags.lowSpo2',
      value: `${spo2}%`,
      suggestedAcuity: 'urgent',
    });
  }

  if (sbp > 0 && sbp < 90) {
    flags.push({
      code: 'HYPOTENSION',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.hypotension',
      value: `${sbp}/${dbp || '--'}`,
      suggestedAcuity: 'emergency',
    });
  } else if (sbp >= 180 || dbp >= 120) {
    flags.push({
      code: 'HYPERTENSIVE_CRISIS',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.hypertensiveCrisis',
      value: `${sbp}/${dbp || '--'}`,
      suggestedAcuity: 'emergency',
    });
  }

  if (hr > 0 && (hr >= 130 || hr < 45)) {
    flags.push({
      code: 'CRITICAL_HEART_RATE',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.criticalHeartRate',
      value: `${hr} bpm`,
      suggestedAcuity: 'emergency',
    });
  } else if (hr >= 110) {
    flags.push({
      code: 'TACHYCARDIA',
      severity: 'warning',
      labelKey: 'healthcare.triage.redFlags.tachycardia',
      value: `${hr} bpm`,
      suggestedAcuity: 'urgent',
    });
  }

  if (temp >= 39.5 || (temp > 0 && temp < 35.0)) {
    flags.push({
      code: 'EXTREME_TEMP',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.extremeTemp',
      value: `${temp}°C`,
      suggestedAcuity: 'emergency',
    });
  } else if (temp >= 38.0) {
    flags.push({
      code: 'FEVER',
      severity: 'warning',
      labelKey: 'healthcare.triage.redFlags.fever',
      value: `${temp}°C`,
      suggestedAcuity: 'urgent',
    });
  }

  if (rr > 0 && (rr >= 30 || rr < 10)) {
    flags.push({
      code: 'RESPIRATORY_DISTRESS',
      severity: 'critical',
      labelKey: 'healthcare.triage.redFlags.respiratoryDistress',
      value: `${rr}/min`,
      suggestedAcuity: 'emergency',
    });
  } else if (rr >= 24) {
    flags.push({
      code: 'TACHYPNOEA',
      severity: 'warning',
      labelKey: 'healthcare.triage.redFlags.tachypnoea',
      value: `${rr}/min`,
      suggestedAcuity: 'urgent',
    });
  }

  const priorityOrder: Record<AcuityLevel, number> = {
    routine: 0,
    priority: 1,
    urgent: 2,
    emergency: 3,
  };
  const suggestedAcuity = flags.reduce<AcuityLevel>(
    (best, flag) =>
      priorityOrder[flag.suggestedAcuity] > priorityOrder[best] ? flag.suggestedAcuity : best,
    'routine',
  );

  return { flags, suggestedAcuity };
}

export function nextVisitStage(stage: VisitStage): VisitStage | null {
  const index = VISIT_STAGE_SEQUENCE.indexOf(stage);
  if (index < 0 || index === VISIT_STAGE_SEQUENCE.length - 1) return null;
  return VISIT_STAGE_SEQUENCE[index + 1];
}

export interface BillBuildInput {
  consultationFee?: number;
  /** Nursing triage / acuity assessment. Zero by default (no separate tariff). */
  triageFee?: number;
  labItems?: ReadonlyArray<{
    test_name: string;
    unit_price?: number | string | null;
  }>;
  radiologyItems?: ReadonlyArray<{
    procedure_name: string;
    modality?: string | null;
    unit_price?: number | string | null;
  }>;
  procedureItems?: ReadonlyArray<{
    procedure_name: string;
    unit_price?: number | string | null;
  }>;
  prescriptionItems?: ReadonlyArray<{
    medication_name: string;
    dosage?: string | null;
    quantity?: number | string | null;
    quantity_dispensed?: number | string | null;
    is_dispensed?: boolean | null;
    unit_price?: number | string | null;
  }>;
  /** Inpatient bed-stay lines, one per ward in a transfer chain. */
  bedStayItems?: ReadonlyArray<InpatientAccommodationBillItem>;
}

/**
 * Build the itemized bill for a visit. Consultation is billed when
 * `consultationFee > 0`, labs/radiology/procedures at their recorded price,
 * and pharmacy items strictly for `quantity_dispensed > 0`.
 */
export function buildBillItems(input: BillBuildInput): BillItem[] {
  const items: BillItem[] = [];

  const consultationFee = roundMoney(toNumber(input.consultationFee ?? CONSULTATION_FEE));
  if (consultationFee > 0) {
    items.push({
      description: 'Medical Consultation & Clinical Assessment',
      category: 'consultation',
      quantity: 1,
      unitPrice: consultationFee,
      total: consultationFee,
    });
  }

  const triageFee = roundMoney(toNumber(input.triageFee ?? 0));
  if (triageFee > 0) {
    items.push({
      description: 'Nursing Triage & Acuity Assessment',
      category: 'consultation',
      quantity: 1,
      unitPrice: triageFee,
      total: triageFee,
    });
  }

  for (const lab of input.labItems ?? []) {
    const price = roundMoney(toNumber(lab.unit_price));
    items.push({
      description: `Lab Test: ${lab.test_name}`,
      category: 'laboratory',
      quantity: 1,
      unitPrice: price,
      total: price,
    });
  }

  for (const scan of input.radiologyItems ?? []) {
    const price = roundMoney(toNumber(scan.unit_price));
    const modality = scan.modality ? ` (${scan.modality.toUpperCase()})` : '';
    items.push({
      description: `Imaging: ${scan.procedure_name}${modality}`,
      category: 'radiology',
      quantity: 1,
      unitPrice: price,
      total: price,
    });
  }

  for (const procedure of input.procedureItems ?? []) {
    const price = roundMoney(toNumber(procedure.unit_price));
    items.push({
      description: `Procedure: ${procedure.procedure_name}`,
      category: 'procedure',
      quantity: 1,
      unitPrice: price,
      total: price,
    });
  }

  for (const rx of input.prescriptionItems ?? []) {
    const dispensedQty = toNumber(rx.quantity_dispensed, 0);
    if (dispensedQty <= 0) continue;
    const quantity = roundMoney(dispensedQty);
    const price = roundMoney(toNumber(rx.unit_price));
    const dosage = rx.dosage ? ` (${rx.dosage})` : '';
    items.push({
      description: `Rx: ${rx.medication_name}${dosage}`,
      category: 'pharmacy',
      quantity,
      unitPrice: price,
      total: roundMoney(quantity * price),
    });
  }

  for (const stay of input.bedStayItems ?? []) {
    const nights = Math.max(1, Math.trunc(toNumber(stay.nights, 1)));
    const nightlyRate = roundMoney(toNumber(stay.dailyRate));
    const total = roundMoney(toNumber(stay.total, nights * nightlyRate));
    if (total <= 0) continue;
    items.push({
      description: stay.description,
      category: 'accommodation',
      quantity: nights,
      unitPrice: nightlyRate,
      total,
      ...(stay.departmentId ? { departmentId: stay.departmentId } : {}),
    });
  }

  return items;
}

export function computeBillTotals(items: readonly BillItem[], tax = 0): {
  subtotal: number;
  tax: number;
  total: number;
} {
  const subtotal = roundMoney(items.reduce((sum, item) => sum + toNumber(item.total), 0));
  const taxAmount = roundMoney(tax);
  return { subtotal, tax: taxAmount, total: roundMoney(subtotal + taxAmount) };
}

// ── Patients ────────────────────────────────────────────────────────────────

/**
 * Next sequential MRN for a business in the current year (PAT-2026-0001).
 *
 * The suffix is read from the highest existing MRN rather than the newest row:
 * a back-dated registration must not recycle a number. The unique constraint on
 * (business_id, mrn) is the final guard against a concurrent writer.
 */
export async function generateNextMrn(businessId: string, now = new Date()): Promise<string> {
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('next_patient_mrn', { p_business_id: businessId, p_year: now.getFullYear() });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('MRN allocation returned no number.');
  return data;
}

/** Create or update a patient. MRNs are generated once and never reissued. */
export async function savePatient(patient: PatientRecord): Promise<PatientRecord> {
  const assignedBranchId = patient.branch_id ?? await getAssignedHealthcareBranchId(patient.business_id);
  const payload: InsertDto<'patients'> = {
    ...patient,
    branch_id: assignedBranchId,
    mrn: patient.mrn?.trim() || (await generateNextMrn(patient.business_id)),
    first_name: patient.first_name.trim(),
    last_name: patient.last_name.trim(),
    billing_type: patient.billing_type || 'cash',
    status: patient.status || 'active',
  };

  const { data, error } = await db
    .from('patients')
    .upsert(payload)
    .select('*')
    .single();

  if (error) throw error;
  return data as unknown as PatientRecord;
}

/** Update an existing patient's demographics, allergies, or insurance details without altering MRN. */
export async function updatePatient(
  businessId: string,
  patientId: string,
  updates: Partial<Omit<PatientRecord, 'id' | 'business_id' | 'mrn'>>,
): Promise<PatientRecord> {
  if (!businessId || !patientId) {
    throw new Error('Business and patient identifiers are required.');
  }

  const patch: UpdateDto<'patients'> = {
    updated_at: new Date().toISOString(),
  };

  if (updates.first_name !== undefined) {
    const first = updates.first_name.trim();
    if (!first) throw new Error('First name is required.');
    patch.first_name = first;
  }
  if (updates.last_name !== undefined) {
    const last = updates.last_name.trim();
    if (!last) throw new Error('Last name is required.');
    patch.last_name = last;
  }
  if (updates.date_of_birth !== undefined) patch.date_of_birth = updates.date_of_birth || null;
  if (updates.gender !== undefined) patch.gender = updates.gender || null;
  if (updates.phone !== undefined) patch.phone = updates.phone?.trim() || null;
  if (updates.email !== undefined) patch.email = updates.email?.trim() || null;
  if (updates.address !== undefined) patch.address = updates.address?.trim() || null;
  if (updates.national_id !== undefined) patch.national_id = updates.national_id?.trim() || null;
  if (updates.blood_group !== undefined) patch.blood_group = updates.blood_group || 'Unknown';
  if (updates.allergies !== undefined) patch.allergies = updates.allergies;
  if (updates.chronic_conditions !== undefined) {
    patch.chronic_conditions = updates.chronic_conditions;
  }
  if (updates.emergency_contact_name !== undefined) {
    patch.emergency_contact_name = updates.emergency_contact_name?.trim() || null;
  }
  if (updates.emergency_contact_phone !== undefined) {
    patch.emergency_contact_phone = updates.emergency_contact_phone?.trim() || null;
  }
  if (updates.billing_type !== undefined) patch.billing_type = updates.billing_type;
  if (updates.insurance_provider !== undefined) {
    patch.insurance_provider = updates.insurance_provider?.trim() || null;
  }
  if (updates.insurance_policy_number !== undefined) {
    patch.insurance_policy_number = updates.insurance_policy_number?.trim() || null;
  }
  if (updates.insurance_member_id !== undefined) {
    patch.insurance_member_id = updates.insurance_member_id?.trim() || null;
  }
  if (updates.status !== undefined && updates.status !== null) patch.status = updates.status;

  const { data, error } = await db
    .from('patients')
    .update(patch)
    .eq('id', patientId)
    .eq('business_id', businessId)
    .select('*')
    .single();

  if (error) throw error;
  return data as unknown as PatientRecord;
}

export async function listPatients(businessId: string, limit = 500): Promise<PatientRecord[]> {
  const { data, error } = await db
    .from('patients')
    .select('*')
    .eq('business_id', businessId)
    .neq('status', 'archived')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as unknown as PatientRecord[];
}

/**
 * Directory search by MRN, name or phone. `term` is passed to PostgREST's ILIKE
 * filters, so callers must keep it short and free of wildcard syntax.
 */
export async function searchPatients(
  businessId: string,
  term: string,
  limit = 100,
): Promise<PatientRecord[]> {
  const cleaned = term.trim().replace(/[.,()%'"]/g, '');
  if (!cleaned) return listPatients(businessId, limit);

  const { data, error } = await db
    .from('patients')
    .select('*')
    .eq('business_id', businessId)
    .neq('status', 'archived')
    .or(`mrn.ilike.%${cleaned}%,first_name.ilike.%${cleaned}%,last_name.ilike.%${cleaned}%,phone.ilike.%${cleaned}%`)
    .order('last_name', { ascending: true })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as unknown as PatientRecord[];
}

export async function getPatient(businessId: string, patientId: string): Promise<PatientRecord> {
  const { data, error } = await db
    .from('patients')
    .select('*')
    .eq('business_id', businessId)
    .eq('id', patientId)
    .single();

  if (error) throw error;
  return data as unknown as PatientRecord;
}

// ── Visits & queue ──────────────────────────────────────────────────────────

export async function generateNextVisitNumber(
  businessId: string,
  now = new Date(),
  branchId?: string | null,
): Promise<string> {
  const resolvedBranchId = branchId ?? (await getAssignedHealthcareBranchId(businessId));
  if (!resolvedBranchId) throw new Error('A healthcare branch is required to allocate a visit number.');
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('next_patient_visit_number', {
    p_business_id: businessId,
    p_branch_id: resolvedBranchId,
    p_year: now.getFullYear(),
  });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('Visit-number allocation returned no number.');
  return data;
}

/** Register a new visit and place the patient in the triage queue. */
export async function checkInPatientVisit(
  businessId: string,
  patientId: string,
  visitType: VisitType = 'outpatient',
  now = new Date(),
  branchId?: string | null,
): Promise<PatientVisit> {
  const { data: patientBranch, error: patientBranchError } = await db
    .from('patients')
    .select('branch_id')
    .eq('business_id', businessId)
    .eq('id', patientId)
    .single();
  if (patientBranchError) throw patientBranchError;
  const resolvedBranchId =
    branchId ??
    (patientBranch?.branch_id === null || patientBranch?.branch_id === undefined
      ? await getAssignedHealthcareBranchId(businessId)
      : (patientBranch.branch_id as string));
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const visitDate = now.toISOString().slice(0, 10);
    const branchForAllocation = resolvedBranchId;
    if (!branchForAllocation) throw new Error('A healthcare branch is required to check in a visit.');
    const [visitNumber, tokenResult] = await Promise.all([
      generateNextVisitNumber(businessId, now, branchForAllocation),
      (db as unknown as {
        rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
      }).rpc('next_healthcare_queue_token', {
        p_business_id: businessId,
        p_branch_id: branchForAllocation,
        p_visit_date: visitDate,
      }),
    ]);
    if (tokenResult.error) throw tokenResult.error;
    if (typeof tokenResult.data !== 'string') throw new Error('Queue-token allocation returned no token.');

    const { data, error } = await db
      .from('patient_visits')
      .insert({
        business_id: businessId,
        branch_id: resolvedBranchId,
        patient_id: patientId,
        visit_number: visitNumber,
        visit_date: visitDate,
        visit_type: visitType,
        stage: 'registered',
        queue_token: tokenResult.data,
      })
      .select('*, patient:patients(*)')
      .single();

    if (!error) return data as unknown as PatientVisit;

    lastError = error;
    // 23505 = unique_violation. Another receptionist took this number; retry
    // with the refreshed maximum instead of surfacing a cryptic DB error.
    if ((error as { code?: string }).code !== '23505') throw error;
  }

  throw lastError instanceof Error ? lastError : new Error('Could not allocate a visit number');
}

/** Active queue for today's board, newest first. */
export async function listActiveVisits(businessId: string): Promise<PatientVisit[]> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .in('stage', ACTIVE_VISIT_STAGES as VisitStage[])
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) throw error;
  return (data ?? []) as unknown as PatientVisit[];
}

/** Every visit that can still be opened for consultation or billing. */
export async function listOpenVisits(businessId: string): Promise<PatientVisit[]> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .in('stage', VISIT_STAGE_SEQUENCE as VisitStage[])
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) throw error;
  return (data ?? []) as unknown as PatientVisit[];
}

export async function getPatientVisit(businessId: string, visitId: string): Promise<PatientVisit> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .eq('id', visitId)
    .single();

  if (error) throw error;
  return data as unknown as PatientVisit;
}

/** Record triage vitals and move the visit to `triaged`. */
export async function recordTriageVitals(
  visitId: string,
  vitals: Partial<PatientVisit>,
  triagedBy?: string | null,
): Promise<void> {
  const { error } = await db
    .from('patient_visits')
    .update({
      systolic_bp: vitals.systolic_bp ?? null,
      diastolic_bp: vitals.diastolic_bp ?? null,
      heart_rate: vitals.heart_rate ?? null,
      temperature: vitals.temperature ?? null,
      respiratory_rate: vitals.respiratory_rate ?? null,
      oxygen_saturation: vitals.oxygen_saturation ?? null,
      weight_kg: vitals.weight_kg ?? null,
      height_cm: vitals.height_cm ?? null,
      blood_sugar_mg_dl: vitals.blood_sugar_mg_dl ?? null,
      triage_notes: vitals.triage_notes ?? null,
      stage: 'triaged',
      triaged_at: new Date().toISOString(),
      triaged_by: triagedBy ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', visitId);

  if (error) throw error;
}

export async function getPendingVisitDiagnostics(
  businessId: string, visitId: string, labAlreadyComplete = false,
): Promise<{ lab: number; radiology: number; procedure: number }> {
  const [labResult, radiologyResult, procedureResult] = await Promise.all([
    labAlreadyComplete ? Promise.resolve({ data: [] as unknown[], error: null }) : db.from('lab_orders').select('id,status').eq('business_id', businessId).eq('visit_id', visitId).not('status', 'in', '(completed,cancelled)'),
    db.from('radiology_orders').select('id,status').eq('business_id', businessId).eq('visit_id', visitId).not('status', 'in', '(completed,cancelled)'),
    db.from('clinical_procedure_orders').select('id,status').eq('business_id', businessId).eq('visit_id', visitId).not('status', 'in', '(completed,cancelled)'),
  ]);
  if (labResult.error) throw labResult.error;
  if (radiologyResult.error) throw radiologyResult.error;
  if (procedureResult.error) throw procedureResult.error;
  return { lab: (labResult.data ?? []).length, radiology: (radiologyResult.data ?? []).length, procedure: (procedureResult.data ?? []).length };
}

export async function advanceVisitStage(visitId: string, stage: VisitStage): Promise<void> {
  const { data: visit, error: visitError } = await db.from('patient_visits')
    .select('business_id, stage, invoice_id, copay_invoice_id').eq('id', visitId).single();
  if (visitError) throw visitError;
  if (!visit) throw new Error('Patient visit not found.');
  const businessId = String(visit.business_id);
  const currentStage = String(visit.stage) as VisitStage;
  if (currentStage === 'admitted' && stage !== 'admitted') {
    throw new Error('This visit is admitted. Discharge the patient through Admissions before advancing the queue.');
  }
  const resultReviewIndex = VISIT_STAGE_SEQUENCE.indexOf('results_review');
  if (VISIT_STAGE_SEQUENCE.indexOf(stage) > resultReviewIndex) {
    const pending = await getPendingVisitDiagnostics(businessId, visitId);
    if (pending.lab || pending.radiology || pending.procedure) {
      throw new Error('Complete all open lab, radiology, and procedure orders, then review results before advancing this visit.');
    }
  }
  if (stage === 'completed') {
    const [{ data: admissions, error: admissionError }, { data: invoices, error: invoiceError }] = await Promise.all([
      db.from('patient_admissions').select('id').eq('business_id', businessId).eq('visit_id', visitId).not('status', 'in', '(discharged,cancelled)'),
      db.from('invoices').select('id,status,amount_due,deleted_at').eq('business_id', businessId).eq('visit_id', visitId),
    ]);
    if (admissionError) throw admissionError;
    if (invoiceError) throw invoiceError;
    if ((admissions ?? []).length) throw new Error('Discharge the patient through Admissions before completing this visit.');
    const activeInvoices = (invoices ?? []).filter((invoice) => !invoice.deleted_at && !['void', 'credit_note'].includes(String(invoice.status)));
    if (!activeInvoices.length) throw new Error('Complete billing for this visit before marking it completed.');
    if (activeInvoices.some((invoice) => String(invoice.status) === 'draft' || Number(invoice.amount_due ?? 0) > 0.01)) {
      throw new Error('Finalize and settle all linked invoices before marking this visit completed.');
    }
  }
  const { error } = await db
    .from('patient_visits')
    .update({
      stage,
      ...(stage === 'completed' || stage === 'cancelled'
        ? { completed_at: new Date().toISOString() }
        : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', visitId);

  if (error) throw error;
}

// ── Consultations ───────────────────────────────────────────────────────────

export async function saveConsultation(
  consultation: ConsultationRecord,
): Promise<ConsultationRecord> {
  if (consultation.id) {
    const { data: existing, error: existingErr } = await db
      .from('clinical_consultations')
      .select('id, status, signed_at')
      .eq('business_id', consultation.business_id)
      .eq('id', consultation.id)
      .maybeSingle();
    if (existingErr) throw existingErr;
    const existingRow = existing as { id?: string; status?: string | null; signed_at?: string | null } | null;
    if (existingRow?.status === 'signed' || Boolean(existingRow?.signed_at)) {
      throw new Error(
        'Signed clinical consultation note is locked and immutable; append a clinical addendum instead.',
      );
    }
  }

  const nextStatus: 'draft' | 'signed' = consultation.status === 'signed' ? 'signed' : 'draft';
  const nowIso = new Date().toISOString();
  const payload = {
    business_id: consultation.business_id,
    visit_id: consultation.visit_id,
    patient_id: consultation.patient_id,
    doctor_id: consultation.doctor_id,
    chief_complaint: consultation.chief_complaint.trim(),
    history_of_present_illness: consultation.history_of_present_illness || null,
    physical_examination: consultation.physical_examination || null,
    diagnosis: consultation.diagnosis.trim(),
    icd10_code: consultation.icd10_code?.trim() || null,
    treatment_plan: consultation.treatment_plan || null,
    doctor_notes: consultation.doctor_notes || null,
    follow_up_date: consultation.follow_up_date || null,
    status: nextStatus,
    signed_at: (nextStatus === 'signed' ? (consultation.signed_at ?? nowIso) : null) as string | null,
    signed_by: (nextStatus === 'signed' ? (consultation.signed_by ?? consultation.doctor_id) : null) as
      | string
      | null,
    updated_at: nowIso,
  };

  const query = consultation.id
    ? db.from('clinical_consultations').update(payload).eq('id', consultation.id)
    : db.from('clinical_consultations').insert(payload);

  const { data, error } = await query.select('*').single();
  if (error) throw error;

  // Stamp the treating clinician on the visit. The billing station reads this
  // field to accrue the doctor's commission when the invoice is posted, so a
  // consultation without it would silently earn the doctor nothing.
  const { error: visitError } = await db
    .from('patient_visits')
    .update({
      attending_doctor_id: consultation.doctor_id,
      updated_at: nowIso,
    })
    .eq('id', consultation.visit_id)
    .eq('business_id', consultation.business_id);
  if (visitError) throw visitError;

  return data as unknown as ConsultationRecord;
}

export async function signConsultation(
  businessId: string,
  consultationId: string,
  signedBy?: string | null,
): Promise<ConsultationRecord> {
  const { data: existing, error: existingErr } = await db
    .from('clinical_consultations')
    .select('id, status, signed_at, doctor_id')
    .eq('business_id', businessId)
    .eq('id', consultationId)
    .maybeSingle();
  if (existingErr) throw existingErr;
  if (!existing) {
    throw new Error('Clinical consultation not found.');
  }
  const existingRow = existing as {
    id: string;
    status?: string | null;
    signed_at?: string | null;
    doctor_id?: string | null;
  };
  if (existingRow.status === 'signed' || Boolean(existingRow.signed_at)) {
    throw new Error('Clinical consultation note is already signed and locked.');
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from('clinical_consultations')
    .update({
      status: 'signed',
      signed_at: nowIso,
      signed_by: signedBy ?? existingRow.doctor_id ?? null,
      updated_at: nowIso,
    })
    .eq('business_id', businessId)
    .eq('id', consultationId)
    .select('*')
    .single();
  if (error) throw error;
  return data as unknown as ConsultationRecord;
}

export async function listConsultationAddenda(
  businessId: string,
  consultationId: string,
): Promise<ConsultationAddendumRecord[]> {
  const { data, error } = await db
    .from('clinical_consultation_addenda')
    .select('*')
    .eq('business_id', businessId)
    .eq('consultation_id', consultationId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as ConsultationAddendumRecord[];
}

export async function addConsultationAddendum(
  input: ConsultationAddendumInput,
): Promise<ConsultationAddendumRecord> {
  const trimmedText = input.addendumText.trim();
  if (!trimmedText) {
    throw new Error('Addendum text is required.');
  }

  const { data: consult, error: consultErr } = await db
    .from('clinical_consultations')
    .select('id, status, signed_at, branch_id')
    .eq('business_id', input.businessId)
    .eq('id', input.consultationId)
    .maybeSingle();
  if (consultErr) throw consultErr;
  const consultRow = consult as {
    id?: string;
    status?: string | null;
    signed_at?: string | null;
    branch_id?: string | null;
  } | null;
  if (!consultRow?.id) {
    throw new Error('Referenced clinical consultation not found.');
  }
  if (consultRow.status !== 'signed' && !consultRow.signed_at) {
    throw new Error('Addenda can only be added after the consultation note is signed and locked.');
  }

  const { data, error } = await db
    .from('clinical_consultation_addenda')
    .insert({
      business_id: input.businessId,
      branch_id: consultRow.branch_id ?? null,
      consultation_id: input.consultationId,
      visit_id: input.visitId,
      patient_id: input.patientId,
      author_id: input.authorId,
      reason: input.reason?.trim() || null,
      addendum_text: trimmedText,
    })
    .select('*')
    .single();
  if (error) throw error;
  return data as unknown as ConsultationAddendumRecord;
}

export async function getConsultationForVisit(
  businessId: string,
  visitId: string,
): Promise<ConsultationRecord | null> {
  const { data, error } = await db
    .from('clinical_consultations')
    .select('*')
    .eq('business_id', businessId)
    .eq('visit_id', visitId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return (data as unknown as ConsultationRecord | null) ?? null;
}

// ── Prescriptions ───────────────────────────────────────────────────────────

/**
 * The visit's editable prescription. Only the pending script is returned: a
 * dispensed script is a clinical record and must never be copied back into the
 * editor, where the next save would prescribe and bill it a second time.
 */
export async function getVisitPrescriptions(
  businessId: string,
  visitId: string,
): Promise<PrescriptionRecord[]> {
  const { data, error } = await db
    .from('prescriptions')
    .select('*, items:prescription_items(*)')
    .eq('business_id', businessId)
    .eq('visit_id', visitId)
    .eq('status', 'pending')
    .order('created_at', { ascending: true });

  if (error) throw error;
  return (data ?? []) as unknown as PrescriptionRecord[];
}

/**
 * Replace this visit's pending prescription with the supplied items.
 *
 * A consultation screen is saved repeatedly; without this, every save would
 * create another prescription and the bill would charge the drug twice. A
 * dispensed prescription is never edited — new medication becomes a new
 * pending prescription instead.
 */
export async function saveVisitPrescription(input: {
  businessId: string; visitId: string; patientId: string; doctorId: string; notes?: string | null;
  patientAllergies?: readonly string[] | null; allergyConfirmed?: boolean; interactionConfirmed?: boolean;
  overrideReason?: string | null; items: PrescriptionItemInput[];
}): Promise<PrescriptionRecord | null> {
  const items = input.items.filter((item) => item.medication_name.trim() !== '');
  const safety = items.length > 0 ? assertPrescriptionSafetyConfirmed(items.map((item) => item.medication_name), {
    patientAllergies: input.patientAllergies, allergyConfirmed: input.allergyConfirmed,
    interactionConfirmed: input.interactionConfirmed, overrideReason: input.overrideReason,
  }) : { overrideSummary: null };
  const notes = [input.notes?.trim() || null, safety.overrideSummary].filter(Boolean).join('\n') || null;
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('save_visit_prescription', {
    p_business_id: input.businessId, p_visit_id: input.visitId, p_patient_id: input.patientId,
    p_doctor_id: input.doctorId, p_notes: notes,
    p_safety_override_reason: safety.overrideSummary ? (input.overrideReason ?? '').trim() : null,
    p_items: items.map((item) => ({ ...item, medication_name: item.medication_name.trim(),
      dosage: item.dosage.trim(), frequency: item.frequency.trim(),
      duration_days: Math.max(1, Math.trunc(toNumber(item.duration_days, 1))),
      quantity: Math.max(1, Math.trunc(toNumber(item.quantity, 1))), unit_price: roundMoney(toNumber(item.unit_price)) })),
  });
  if (error) throw error;
  return data as PrescriptionRecord | null;
}

// ── Lab orders ──────────────────────────────────────────────────────────────

/** The visit's editable lab order (open orders only; collected/completed
 *  results are records, not draft lines). */
export async function getVisitLabOrders(
  businessId: string,
  visitId: string,
): Promise<LabOrderRecord[]> {
  const { data, error } = await db
    .from('lab_orders')
    .select('*, items:lab_order_items(*)')
    .eq('business_id', businessId)
    .eq('visit_id', visitId)
    .eq('status', 'ordered')
    .order('created_at', { ascending: true });

  if (error) throw error;
  return (data ?? []) as unknown as LabOrderRecord[];
}

/** Read-only diagnostic records for clinician review. Include every supported
 *  lab order state except cancelled; editable drafts continue using
 *  getVisitLabOrders above. */
export async function getVisitLabResults(
  businessId: string,
  visitId: string,
): Promise<LabOrderRecord[]> {
  const { data, error } = await db
    .from('lab_orders')
    .select('*, items:lab_order_items(*)')
    .eq('business_id', businessId)
    .eq('visit_id', visitId)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: true });

  if (error) throw error;
  return (data ?? []) as unknown as LabOrderRecord[];
}

/** Replace the visit's open lab order with the supplied tests (same rationale
 *  as saveVisitPrescription: resaving a consultation must not double-bill). */
export async function saveVisitLabOrder(input: {
  businessId: string; visitId: string; patientId: string; doctorId: string;
  clinicalIndication?: string | null; items: LabOrderItemInput[];
}): Promise<LabOrderRecord | null> {
  const items = input.items.filter((item) => item.test_name.trim() !== '');
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('save_visit_lab_order', {
    p_business_id: input.businessId, p_visit_id: input.visitId, p_patient_id: input.patientId,
    p_doctor_id: input.doctorId, p_clinical_indication: input.clinicalIndication ?? null,
    p_items: items.map((item) => ({ ...item, test_name: item.test_name.trim(), test_code: item.test_code?.trim() || null,
      unit_price: roundMoney(toNumber(item.unit_price)) })),
  });
  if (error) throw error;
  return data as LabOrderRecord | null;
}

// ── Medications & consultation tariff catalogue ─────────────────────────────

/**
 * Resolve the active consultation service fee from the Healthcare Catalogue
 * (`products` where `healthcare_item_type = 'service'`). Falls back to
 * `CONSULTATION_FEE` when no matching tariff is configured.
 */
export async function resolveConsultationTariff(
  businessId: string,
  visitType?: string | null,
  preferredProductId?: string | null,
): Promise<{ fee: number; label: string; departmentId: string | null }> {
  try {
    const { data, error } = await db
      .from('products')
      .select('id, name, sale_price, unit_price, healthcare_item_type, is_active, department_id')
      .eq('business_id', businessId)
      .eq('healthcare_item_type', 'service')
      .order('name', { ascending: true });

    if (error || !data || data.length === 0) {
      return { fee: CONSULTATION_FEE, label: 'Medical Consultation & Clinical Assessment', departmentId: null };
    }

    const rows = (data as Array<Record<string, unknown>>).filter(
      (r) => r.is_active !== false,
    );
    if (rows.length === 0) {
      return { fee: CONSULTATION_FEE, label: 'Medical Consultation & Clinical Assessment', departmentId: null };
    }

    const matchById = preferredProductId
      ? rows.find((r) => String(r.id) === preferredProductId)
      : undefined;

    const normalizedType = (visitType ?? '').toLowerCase();
    const keywordHints =
      normalizedType === 'follow_up'
        ? ['follow-up', 'follow up', 'review']
        : normalizedType === 'telemedicine'
          ? ['telemedicine', 'telehealth', 'video consult']
          : normalizedType === 'emergency'
            ? ['emergency', 'urgent', 'casualty']
            : ['general consultation', 'outpatient consultation', 'consultation', 'opd consult'];

    const matchByType =
      matchById ??
      rows.find((r) => {
        const name = String(r.name ?? '').toLowerCase();
        return keywordHints.some((kw) => name.includes(kw));
      }) ??
      rows.find((r) => String(r.name ?? '').toLowerCase().includes('consult'));

    if (!matchByType) {
      return { fee: CONSULTATION_FEE, label: 'Medical Consultation & Clinical Assessment', departmentId: null };
    }

    const rawPrice = matchByType.sale_price ?? matchByType.unit_price;
    const hasConfiguredPrice =
      rawPrice !== null && rawPrice !== undefined && String(rawPrice).trim() !== '';
    const parsedPrice = hasConfiguredPrice
      ? roundMoney(toNumber(rawPrice, CONSULTATION_FEE))
      : CONSULTATION_FEE;
    return {
      fee: parsedPrice >= 0 ? parsedPrice : CONSULTATION_FEE,
      label: String(matchByType.name ?? 'Medical Consultation & Clinical Assessment'),
      departmentId: matchByType.department_id ? String(matchByType.department_id) : null,
    };
  } catch {
    return { fee: CONSULTATION_FEE, label: 'Medical Consultation & Clinical Assessment', departmentId: null };
  }
}

/**
 * Search the tenant's product catalogue for active, dispensable medications
 * and enrich each match with live FEFO batch stock & nearest expiry.
 */
export async function searchMedications(
  businessId: string,
  term: string,
  limit = 8,
): Promise<MedicationSearchResult[]> {
  const cleaned = term.trim().replace(/[.,()%'"]/g, '');
  if (cleaned.length < 2) return [];

  const { data, error } = await db
    .from('products')
    .select('id, name, sale_price, unit_price, is_active, is_dispensable, strength, dosage_form, unit_of_measure')
    .eq('business_id', businessId)
    .ilike('name', `%${cleaned}%`)
    .order('name', { ascending: true })
    .limit(Math.max(limit * 2, limit));

  if (error) throw error;

  const activeProducts = ((data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => row.is_active !== false && row.is_dispensable !== false)
    .slice(0, limit);

  if (activeProducts.length === 0) return [];

  const today = new Date().toISOString().slice(0, 10);
  const stockByName = new Map<string, { qty: number; nearestExpiry: string | null }>();
  try {
    const { data: batchRows } = await db
      .from('medication_batches')
      .select('medication_name, quantity_on_hand, expiry_date')
      .eq('business_id', businessId)
      .order('expiry_date', { ascending: true });

    for (const batch of (batchRows ?? []) as Array<Record<string, unknown>>) {
      const nameKey = String(batch.medication_name ?? '').trim().toLowerCase();
      const qty = toNumber(batch.quantity_on_hand, 0);
      const expiry = String(batch.expiry_date ?? '');
      if (!nameKey || qty <= 0 || (expiry && expiry <= today)) continue;
      const existing = stockByName.get(nameKey) ?? { qty: 0, nearestExpiry: null };
      existing.qty = roundMoney(existing.qty + qty);
      if (!existing.nearestExpiry || (expiry && expiry < existing.nearestExpiry)) {
        existing.nearestExpiry = expiry || existing.nearestExpiry;
      }
      stockByName.set(nameKey, existing);
    }
  } catch {
    // Stock lookup is advisory; minimal test mocks may omit medication_batches.
  }

  return activeProducts.map((row) => {
    const name = String(row.name ?? '');
    const stock = stockByName.get(name.trim().toLowerCase());
    return {
      id: String(row.id),
      name,
      unit_price: roundMoney(toNumber(row.sale_price ?? row.unit_price)),
      strength: row.strength ? String(row.strength) : null,
      dosage_form: row.dosage_form ? String(row.dosage_form) : null,
      unit_of_measure: row.unit_of_measure ? String(row.unit_of_measure) : null,
      available_stock: stock?.qty ?? 0,
      nearest_expiry: stock?.nearestExpiry ?? null,
      is_dispensable: row.is_dispensable !== false,
    };
  });
}

// ── Billing ─────────────────────────────────────────────────────────────────

const NON_CONSULTATION_VISIT_TYPES = new Set([
  'pharmacy_only',
  'lab_only',
  'radiology_only',
  'walk_in_pharmacy',
  'walk_in_lab',
]);

/** Compile the itemized bill for a patient visit (consultation + lab + radiology + procedure + Rx + accommodation). */
export async function getPatientVisitBill(
  visitId: string,
  options?: {
    consultationFee?: number;
    consultationLabel?: string;
    includeConsultation?: boolean;
    taxRate?: number;
    taxPolicy?: HealthcareTaxPolicy;
  },
): Promise<PatientBillSummary> {
  const { data: visit, error: visitError } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('id', visitId)
    .single();

  if (visitError) throw visitError;
  if (!visit) throw new Error('Patient visit not found');

  const typedVisit = visit as unknown as PatientVisit;
  const patient = typedVisit.patient ?? null;
  const consultGatedOff =
    options?.includeConsultation === false ||
    NON_CONSULTATION_VISIT_TYPES.has((typedVisit.visit_type ?? '').toLowerCase());

  const [
    { data: labOrders, error: labError },
    { data: prescriptions, error: rxError },
    { data: radiologyOrders, error: radiologyError },
    { data: procedureOrders, error: procedureError },
    resolvedConsult,
  ] = await Promise.all([
    db
      .from('lab_orders')
      .select('id, status, items:lab_order_items(id, lab_order_id, test_name, test_code, unit_price, result_status, created_at)')
      .eq('visit_id', visitId)
      .neq('status', 'cancelled'),
    db
      .from('prescriptions')
      .select('id, status, items:prescription_items(id, prescription_id, medication_name, dosage, frequency, duration_days, quantity, quantity_dispensed, unit_price, product_id, is_dispensed, created_at)')
      .eq('visit_id', visitId)
      .neq('status', 'cancelled'),
    db
      .from('radiology_orders')
      .select('id, status, items:radiology_order_items(id, radiology_order_id, modality, procedure_name, body_site, unit_price, status, created_at)')
      .eq('visit_id', visitId)
      .neq('status', 'cancelled'),
    db
      .from('clinical_procedure_orders')
      .select('id, business_id, visit_id, patient_id, doctor_id, procedure_code, procedure_name, category, status, unit_price, performed_by, performed_at, created_at')
      .eq('visit_id', visitId)
      .neq('status', 'cancelled'),
    consultGatedOff
      ? Promise.resolve({
          fee: 0,
          label: 'Medical Consultation & Clinical Assessment',
          departmentId: null,
        })
      : options?.consultationFee !== undefined
        ? Promise.resolve({
            fee: options.consultationFee,
            label: options.consultationLabel ?? 'Medical Consultation & Clinical Assessment',
            departmentId: null,
          })
        : resolveConsultationTariff(typedVisit.business_id, typedVisit.visit_type),
  ]);

  if (labError) throw labError;
  if (rxError) throw rxError;
  if (radiologyError) throw radiologyError;
  if (procedureError) throw procedureError;

  const labItems = ((labOrders ?? []) as Array<{ items?: LabOrderItemRecord[] }>).flatMap(
    (order) => order.items ?? [],
  );
  const prescriptionItems = ((prescriptions ?? []) as Array<{ items?: PrescriptionItemRecord[] }>).flatMap(
    (rx) => rx.items ?? [],
  );
  const radiologyItems = (
    (radiologyOrders ?? []) as Array<{
      items?: Array<{
        id?: string;
        procedure_name?: string;
        modality?: string;
        unit_price?: number | string | null;
        status?: string;
      }>;
    }>
  )
    .flatMap((order) =>
      (order.items ?? []).filter((item) => item.status !== 'cancelled'),
    )
    .filter(
      (
        item,
      ): item is {
        id?: string;
        procedure_name: string;
        modality?: string;
        unit_price?: number | string | null;
        status?: string;
      } => Boolean(item.procedure_name),
    );
  const procedureItems = ((procedureOrders ?? []) as Array<{
    id?: string;
    procedure_name?: string;
    unit_price?: number | string | null;
  }>).filter(
    (procedure): procedure is { id?: string; procedure_name: string; unit_price?: number | string | null } =>
      Boolean(procedure.procedure_name),
  );

  // Inpatient bed-stay lines are computed from the admission's allocation
  // history, so a transfer produces one line per ward at its applied rate.
  const bedStayCharges = await getVisitBedStayCharges(typedVisit.business_id, visitId);
  const baseRawItems = buildBillItems({
    consultationFee: resolvedConsult.fee,
    labItems,
    radiologyItems,
    procedureItems,
    prescriptionItems,
    bedStayItems: toAccommodationBillItems(bedStayCharges),
  });
  const sourceKeysByDescription = new Map<string, string[]>();
  const registerSource = (description: string, key: string) => {
    const keys = sourceKeysByDescription.get(description) ?? [];
    keys.push(key);
    sourceKeysByDescription.set(description, keys);
  };
  registerSource('Medical Consultation & Clinical Assessment', `consultation:${visitId}`);
  for (const [index, item] of labItems.entries()) registerSource(`Lab Test: ${item.test_name}`, `lab_item:${item.id ?? `${visitId}:${index}`}`);
  for (const [index, item] of radiologyItems.entries()) {
    const modality = item.modality ? ` (${item.modality.toUpperCase()})` : '';
    registerSource(`Imaging: ${item.procedure_name}${modality}`, `rad_item:${item.id ?? `${visitId}:${index}`}`);
  }
  for (const [index, item] of procedureItems.entries()) registerSource(`Procedure: ${item.procedure_name}`, `procedure:${item.id ?? `${visitId}:${index}`}`);
  for (const [index, item] of prescriptionItems.entries()) {
    if (toNumber(item.quantity_dispensed, 0) > 0) {
      const dosage = item.dosage ? ` (${item.dosage})` : '';
      registerSource(`Rx: ${item.medication_name}${dosage}`, `dispensation:${item.id ?? `${visitId}:${index}`}`);
    }
  }
  for (const [index, stay] of bedStayCharges.entries()) {
    const nights = Math.max(1, Math.trunc(toNumber(stay.nights, 1)));
    if (nights > 0 && stay.dailyRate > 0 && stay.totalCharge > 0) {
      const bed = stay.bedNumber ? ` - ${stay.bedNumber}` : '';
      const nightLabel = nights === 1 ? 'night' : 'nights';
      registerSource(`Bed stay: ${stay.wardName || 'Ward'}${bed} (${nights} ${nightLabel})`,
        `admission_bed:${stay.bedId ?? `${visitId}:${index}`}:${stay.assignedAt}`);
    }
  }
  const rawItems = baseRawItems.map((item) => {
    const sourceKeys = sourceKeysByDescription.get(item.description);
    const sourceKey = sourceKeys?.shift();
    if (!sourceKey) throw new Error(`Unable to resolve stable billed-item source for ${item.description}`);
    return { ...item, sourceKey };
  });
  if (rawItems[0] && rawItems[0].category === 'consultation') {
    rawItems[0].description = resolvedConsult.label;
    if (resolvedConsult.departmentId) {
      rawItems[0].departmentId = resolvedConsult.departmentId;
    }
  }

  // Resolve department / cost-centre attribution for each bill line (gracefully
  // skipping if departments or products are unavailable in minimal test doubles).
  const costCentredItems = await attachCostCentresToBillItems(typedVisit.business_id, rawItems, {
    prescriptionItems,
  });

  // Resolve healthcare tax policy (defaults to statutory 0% vat_exempt unless
  // configured on businesses.healthcare_tax_mode / products.sales_tax_code / options).
  const taxResolved = await resolveHealthcareBillTaxation(
    typedVisit.business_id,
    costCentredItems,
    {
      prescriptionItems,
      visitDate: (typedVisit.visit_date ?? typedVisit.created_at ?? '').slice(0, 10) || undefined,
      taxRate: options?.taxRate,
      taxPolicy: options?.taxPolicy,
    },
  );

  return {
    visitId,
    branchId: typedVisit.branch_id ?? null,
    invoiceId: typedVisit.invoice_id ?? null,
    copayInvoiceId: typedVisit.copay_invoice_id ?? null,
    patientId: patient?.id ?? null,
    patientName: `${patient?.first_name ?? ''} ${patient?.last_name ?? ''}`.trim(),
    mrn: patient?.mrn ?? '',
    billingType: patient?.billing_type ?? 'cash',
    insuranceProvider: patient?.insurance_provider ?? null,
    insurancePolicyNumber: patient?.insurance_policy_number ?? null,
    insuranceMemberId: patient?.insurance_member_id ?? null,
    doctorId: typedVisit.attending_doctor_id ?? null,
    items: taxResolved.items,
    subtotal: taxResolved.subtotal,
    tax: taxResolved.tax,
    total: taxResolved.total,
  };
}

function toValidInvoiceTaxCode(code: string | undefined): Database['public']['Enums']['tax_code'] {
  const valid = Constants.public.Enums.tax_code as readonly string[];
  return code && valid.includes(code)
    ? (code as Database['public']['Enums']['tax_code'])
    : 'vat_exempt';
}

async function resolveHealthcareBillTaxation(
  businessId: string,
  items: BillItem[],
  context: {
    prescriptionItems: PrescriptionItemRecord[];
    visitDate?: string;
    taxRate?: number;
    taxPolicy?: HealthcareTaxPolicy;
  },
): Promise<{
  items: BillItem[];
  subtotal: number;
  tax: number;
  total: number;
}> {
  if (typeof context.taxRate === 'number' && Number.isFinite(context.taxRate)) {
    const rate = Math.max(0, context.taxRate);
    return applyHealthcareBillTaxes(items, {
      mode: rate > 0 ? 'standard_vat' : 'exempt',
      explicitRateFraction: rate,
      asOfDate: context.visitDate,
    });
  }

  let policy: HealthcareTaxPolicy = context.taxPolicy ?? DEFAULT_HEALTHCARE_TAX_POLICY;
  if (!context.taxPolicy) {
    try {
      const { data: bizRow } = await db
        .from('businesses')
        .select('vat_registered, healthcare_tax_mode, healthcare_taxable_categories')
        .eq('id', businessId)
        .maybeSingle();

      if (bizRow) {
        const mode = normaliseHealthcareTaxMode(
          (bizRow as Record<string, unknown>).healthcare_tax_mode,
        );
        const rawCategories = (bizRow as Record<string, unknown>).healthcare_taxable_categories;
        const taxableCategories = Array.isArray(rawCategories)
          ? rawCategories.map((c) => String(c))
          : [];
        const vatRegistered = (bizRow as Record<string, unknown>).vat_registered !== false;

        if (mode !== 'exempt') {
          const { data: taxRows } = await db
            .from('tax_configurations')
            .select('id, tax_code, name, rate, is_active, effective_from, effective_to, mra_reference')
            .eq('business_id', businessId)
            .eq('is_active', true);

          policy = {
            mode,
            taxableCategories,
            vatRegistered,
            taxPeriods: (taxRows ?? []) as unknown as TaxRatePeriod[],
            asOfDate: context.visitDate,
          };
        }
      }
    } catch {
      policy = DEFAULT_HEALTHCARE_TAX_POLICY;
    }
  }

  if (policy.mode === 'exempt' && typeof policy.explicitRateFraction !== 'number') {
    return applyHealthcareBillTaxes(items, policy);
  }

  // Enrich pharmacy lines with products.sales_tax_code when non-exempt tax mode is active.
  let enrichedItems = items;
  if (context.prescriptionItems.length > 0 && items.some((i) => !i.productTaxCode)) {
    try {
      const { data: productRows } = await db
        .from('products')
        .select('id, name, sales_tax_code')
        .eq('business_id', businessId);

      const taxByProductId = new Map<string, string>();
      const taxByProductName = new Map<string, string>();
      for (const product of (productRows ?? []) as Array<{
        id: string;
        name: string;
        sales_tax_code?: string | null;
      }>) {
        if (!product.sales_tax_code) continue;
        taxByProductId.set(product.id, product.sales_tax_code);
        taxByProductName.set(product.name.trim().toLowerCase(), product.sales_tax_code);
      }

      const rxTaxByDescription = new Map<string, string>();
      for (const rx of context.prescriptionItems) {
        const code =
          (rx.product_id ? taxByProductId.get(rx.product_id) : undefined) ??
          taxByProductName.get(rx.medication_name.trim().toLowerCase());
        if (code) {
          const dosage = rx.dosage ? ` (${rx.dosage})` : '';
          rxTaxByDescription.set(`Rx: ${rx.medication_name}${dosage}`, code);
        }
      }

      enrichedItems = items.map((item) => {
        if (item.productTaxCode || item.category !== 'pharmacy') return item;
        const taxCode = rxTaxByDescription.get(item.description);
        return taxCode ? { ...item, productTaxCode: taxCode } : item;
      });
    } catch {
      enrichedItems = items;
    }
  }

  return applyHealthcareBillTaxes(enrichedItems, policy);
}

async function attachCostCentresToBillItems(
  businessId: string,
  items: BillItem[],
  context: { prescriptionItems: PrescriptionItemRecord[] },
): Promise<BillItem[]> {
  try {
    const [{ data: deptRows }, { data: productRows }] = await Promise.all([
      db
        .from('departments')
        .select('id, name, code, cost_centre, centre_type, is_active')
        .eq('business_id', businessId)
        .eq('is_active', true),
      db
        .from('products')
        .select('id, name, department_id')
        .eq('business_id', businessId)
        .not('department_id', 'is', null),
    ]);

    const depts = (deptRows ?? []) as Array<{
      id: string;
      name: string;
      code?: string | null;
      cost_centre?: string | null;
      centre_type?: string | null;
    }>;
    const products = (productRows ?? []) as Array<{
      id: string;
      name: string;
      department_id?: string | null;
    }>;

    if (depts.length === 0 && items.every((item) => !item.departmentId)) {
      return items;
    }

    const deptById = new Map(depts.map((dept) => [dept.id, dept]));
    const productDeptById = new Map<string, string>();
    const productDeptByName = new Map<string, string>();
    for (const product of products) {
      if (!product.department_id) continue;
      productDeptById.set(product.id, product.department_id);
      productDeptByName.set(product.name.trim().toLowerCase(), product.department_id);
    }

    const findDeptByHints = (
      keywords: readonly string[],
      preferredTypes: readonly string[] = [],
    ): { id: string; name: string } | null => {
      const match = depts.find((dept) => {
        const haystack = `${dept.name} ${dept.code ?? ''} ${dept.cost_centre ?? ''}`.toLowerCase();
        const keywordMatch = keywords.some((kw) => haystack.includes(kw));
        if (!keywordMatch) return false;
        return preferredTypes.length === 0 || preferredTypes.includes(dept.centre_type ?? 'department');
      });
      if (match) return match;
      return (
        depts.find((dept) => {
          const haystack = `${dept.name} ${dept.code ?? ''} ${dept.cost_centre ?? ''}`.toLowerCase();
          return keywords.some((kw) => haystack.includes(kw));
        }) ?? null
      );
    };

    const rxDeptByDescription = new Map<string, string>();
    for (const rx of context.prescriptionItems) {
      const productDept =
        (rx.product_id ? productDeptById.get(rx.product_id) : undefined) ??
        productDeptByName.get(rx.medication_name.trim().toLowerCase());
      if (productDept) {
        const dosage = rx.dosage ? ` (${rx.dosage})` : '';
        rxDeptByDescription.set(`Rx: ${rx.medication_name}${dosage}`, productDept);
      }
    }

    const defaultForCategory: Partial<Record<BillingCategory, { id: string; name: string } | null>> = {
      consultation: findDeptByHints(['outpatient', 'opd', 'consult', 'clinic'], ['clinical_unit', 'department']),
      laboratory: findDeptByHints(['lab', 'pathology', 'diagnostic'], ['diagnostic_unit', 'department']),
      radiology: findDeptByHints(['radiology', 'imaging', 'x-ray', 'xray', 'ultrasound'], ['diagnostic_unit', 'department']),
      pharmacy: findDeptByHints(['pharmacy', 'dispensary'], ['clinical_unit', 'department']),
      procedure: findDeptByHints(['theatre', 'procedure', 'surgical', 'opd', 'nursing'], ['clinical_unit', 'department']),
    };

    return items.map((item) => {
      if (item.departmentId) {
        const dept = deptById.get(item.departmentId);
        return {
          ...item,
          departmentName: item.departmentName ?? dept?.name ?? null,
        };
      }
      if (item.category === 'pharmacy') {
        const rxDeptId = rxDeptByDescription.get(item.description);
        if (rxDeptId) {
          return {
            ...item,
            departmentId: rxDeptId,
            departmentName: deptById.get(rxDeptId)?.name ?? null,
          };
        }
      }
      const fallback = defaultForCategory[item.category] ?? null;
      if (!fallback) return item;
      return {
        ...item,
        departmentId: fallback.id,
        departmentName: fallback.name,
      };
    });
  } catch {
    return items;
  }
}

/**
 * Post the visit bill to Ledgr Invoicing as a draft AR invoice and link the
 * visit to it. Medical lines are VAT exempt, so tax fields stay at zero.
 *
 * A patient is not an AR customer, so the caller chooses the payer contact
 * (an insurer, a corporate account, or a customer contact created for the
 * patient under Contacts — patients are never contacts; see HEALTH-004).
 */
export async function createInvoiceForVisit(input: {
  businessId: string;
  visitId: string;
  contactId: string;
  currency: string;
  branchId?: string | null;
  createdBy?: string | null;
  dueInDays?: number;
  /**
   * Optional payer-share lines. Insurance billing passes the insurer portion of
   * each split line so the draft AR invoice bills the HMO, not the full gross
   * bill. Cash billing omits this and keeps the Phase 1 full-bill behaviour.
   */
  invoiceLines?: BillItem[];
  /**
   * When true, this invoice bills the patient's co-pay share in a split-billed
   * visit: links `copay_invoice_id` on `patient_visits` and skips duplicate
   * doctor commission accrual (already accrued on the full visit bill).
   */
  isCopay?: boolean;
  consultationFee?: number;
  consultationLabel?: string;
  taxRate?: number;
  taxPolicy?: HealthcareTaxPolicy;
  /** Optional UUID idempotency key forwarded to `create_invoice_with_lines`. */
  clientKey?: string;
}): Promise<CreatedInvoice> {
  if (!input.contactId) throw new Error('Select the invoice customer or payer first');

  const bill = await getPatientVisitBill(input.visitId, {
    ...(input.consultationFee !== undefined ? { consultationFee: input.consultationFee } : {}),
    ...(input.consultationLabel ? { consultationLabel: input.consultationLabel } : {}),
    ...(input.taxRate !== undefined ? { taxRate: input.taxRate } : {}),
    ...(input.taxPolicy ? { taxPolicy: input.taxPolicy } : {}),
  });
  if (bill.items.length === 0) throw new Error('This visit has no billable items');

  const invoiceItems = (input.invoiceLines ?? bill.items)
    .map((item) => {
      if (item.sourceKey) return item;
      const normalizedDescription = item.description.replace(/ \(Patient Co-Pay\)$/, '');
      const source = bill.items.find((candidate) => candidate.description === normalizedDescription);
      if (source?.sourceKey) return { ...item, sourceKey: source.sourceKey };
      const fallbackKey = item.category === 'accommodation'
        ? `admission_bed:${input.visitId}:${normalizedDescription}`
        : `${item.category}:${input.visitId}:${normalizedDescription}`;
      return { ...item, sourceKey: fallbackKey };
    })
    .filter((item) => Number.isFinite(item.total) && item.total > 0);
  if (invoiceItems.length === 0) throw new Error('This visit has no billable items');

  const resolvedLineRows = invoiceItems.map((item, index) => {
    const lineRate =
      typeof item.taxRate === 'number' && Number.isFinite(item.taxRate)
        ? Math.max(0, item.taxRate)
        : MEDICAL_TAX_RATE;
    const lineTaxAmount =
      typeof item.taxAmount === 'number' && Number.isFinite(item.taxAmount)
        ? roundMoney(Math.max(0, item.taxAmount))
        : lineRate > 0
          ? fromMinorUnits(Math.round(toMinorUnits(item.total) * lineRate))
          : 0;
    const lineTaxCode = toValidInvoiceTaxCode(
      item.taxCode ?? (lineTaxAmount > 0 ? 'vat_standard' : 'vat_exempt'),
    );
    const lineTotal = roundMoney(item.total + lineTaxAmount);
    return {
      line_number: index + 1,
      source_key: item.sourceKey,
      billing_category: item.category,
      description: item.description,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      line_subtotal: item.total,
      line_total: lineTotal,
      discount_amount: 0,
      discount_percent: 0,
      tax_amount: lineTaxAmount,
      tax_rate: lineRate,
      tax_code: lineTaxCode,
      department_id: item.departmentId ?? null,
    };
  });

  const invoiceSubtotal = fromMinorUnits(
    sumMinorUnits(resolvedLineRows.map((line) => toMinorUnits(line.line_subtotal))),
  );
  const invoiceTax = fromMinorUnits(
    sumMinorUnits(resolvedLineRows.map((line) => toMinorUnits(line.tax_amount))),
  );
  const invoiceTaxableAmount = fromMinorUnits(
    sumMinorUnits(
      resolvedLineRows
        .filter((line) => line.tax_amount > 0)
        .map((line) => toMinorUnits(line.line_subtotal)),
    ),
  );
  const invoiceTotal = roundMoney(invoiceSubtotal + invoiceTax);

  const invoiceNumber = await repos.business.reserveNextInvoiceNumber(input.businessId);
  const issueDate = new Date();
  const dueDate = new Date(issueDate);
  dueDate.setDate(dueDate.getDate() + (input.dueInDays ?? 0));

  const distinctDepartments = [
    ...new Set(
      invoiceItems
        .map((item) => item.departmentId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const headerDepartmentId =
    distinctDepartments.length === 1 &&
    invoiceItems.every((item) => item.departmentId === distinctDepartments[0])
      ? distinctDepartments[0]
      : null;

  const invoiceHeader = {
    business_id: input.businessId,
    branch_id: input.branchId ?? bill.branchId ?? null,
    contact_id: input.contactId,
    visit_id: input.visitId,
    is_copay: Boolean(input.isCopay),
    invoice_number: invoiceNumber,
    invoice_type: 'invoice',
    status: 'draft',
    issue_date: issueDate.toISOString().slice(0, 10),
    due_date: dueDate.toISOString().slice(0, 10),
    currency: input.currency,
    exchange_rate: 1,
    rate_is_stale: false,
    template: 'professional',
    subtotal: invoiceSubtotal,
    discount_amount: 0,
    discount_percent: 0,
    taxable_amount: invoiceTaxableAmount,
    vat_amount: invoiceTax,
    wht_amount: 0,
    total_amount: invoiceTotal,
    amount_paid: 0,
    amount_due: invoiceTotal,
    department_id: headerDepartmentId,
    notes: input.isCopay
      ? `Patient co-pay · visit ${input.visitId} · MRN ${bill.mrn}`
      : `Patient visit ${input.visitId} · MRN ${bill.mrn}`,
    created_by: input.createdBy ?? null,
  };
  const commissionItems = bill.items.map((item) => ({
    source_key: item.sourceKey,
    category: item.category,
    amount: roundMoney(item.total),
    description: item.description,
  }));
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('create_visit_invoice', {
    p_business_id: input.businessId,
    p_visit_id: input.visitId,
    p_invoice: invoiceHeader,
    p_lines: resolvedLineRows,
    p_is_copay: Boolean(input.isCopay),
    p_client_key: input.clientKey ?? null,
    p_commission_items: commissionItems,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('invoice' in data)) {
    throw new Error('Healthcare invoice creation returned no invoice.');
  }
  const result = data as { invoice: Record<string, unknown> };
  if (!result.invoice || typeof result.invoice.id !== 'string') throw new Error('Healthcare invoice creation returned no invoice id.');
  return {
    invoiceId: result.invoice.id,
    invoiceNumber: String(result.invoice.invoice_number ?? invoiceNumber),
    total: roundMoney(toNumber(result.invoice.total_amount, invoiceTotal)),
  };
}

export interface CreateInsuranceVisitBillingInput {
  businessId: string;
  visitId: string;
  patientId: string;
  providerId: string;
  insurerContactId: string;
  copayContactId?: string | null;
  currency: string;
  branchId?: string | null;
  insurerDueInDays?: number;
  insurerLines: BillItem[];
  copayLines?: BillItem[];
  policyNumber?: string;
  memberId?: string;
  preAuthCode?: string;
  totalBillAmount: number;
  patientCopayAmount: number;
  insurerClaimAmount: number;
  claimItems: Array<{ category: string; description: string; grossAmount: number; patientShare: number; insurerShare: number }>;
}

/** Create insurer invoice, optional patient co-pay invoice, and claim atomically. */
export async function createInsuranceVisitBilling(input: CreateInsuranceVisitBillingInput): Promise<{
  invoice: CreatedInvoice;
  copayInvoice: CreatedInvoice | null;
  claim: InsuranceClaim;
}> {
  const toPayload = async (contactId: string, items: BillItem[], copay: boolean, dueInDays: number) => {
    const validItems = items.filter((item) => Number.isFinite(item.total) && item.total > 0);
    if (!validItems.length) throw new Error('This visit has no billable items');
    const issueDate = new Date();
    const dueDate = new Date(issueDate);
    dueDate.setDate(dueDate.getDate() + dueInDays);
    const lines = validItems.map((item, index) => {
      const taxRate = typeof item.taxRate === 'number' && Number.isFinite(item.taxRate) ? Math.max(0, item.taxRate) : MEDICAL_TAX_RATE;
      const taxAmount = typeof item.taxAmount === 'number' && Number.isFinite(item.taxAmount)
        ? roundMoney(Math.max(0, item.taxAmount)) : (taxRate > 0 ? fromMinorUnits(Math.round(toMinorUnits(item.total) * taxRate)) : 0);
      const sourceKey = item.sourceKey ?? `${item.category}:${input.visitId}:${item.description}`;
      return {
        line_number: index + 1, source_key: sourceKey, billing_category: item.category,
        description: item.description, quantity: item.quantity, unit_price: item.unitPrice,
        line_subtotal: item.total, line_total: roundMoney(item.total + taxAmount),
        discount_amount: 0, discount_percent: 0, tax_amount: taxAmount, tax_rate: taxRate,
        tax_code: toValidInvoiceTaxCode(item.taxCode ?? (taxAmount > 0 ? 'vat_standard' : 'vat_exempt')),
        department_id: item.departmentId ?? null,
      };
    });
    const subtotal = roundMoney(lines.reduce((sum, line) => sum + line.line_subtotal, 0));
    const vat = roundMoney(lines.reduce((sum, line) => sum + line.tax_amount, 0));
    const total = roundMoney(subtotal + vat);
    const clientKey = newSaveClientKey();
    const invoice = {
      business_id: input.businessId, branch_id: input.branchId ?? null, contact_id: contactId,
      visit_id: input.visitId, is_copay: copay, invoice_number: await repos.business.reserveNextInvoiceNumber(input.businessId),
      invoice_type: 'invoice', status: 'draft', issue_date: issueDate.toISOString().slice(0, 10),
      due_date: dueDate.toISOString().slice(0, 10), currency: input.currency, exchange_rate: 1,
      rate_is_stale: false, template: 'professional', subtotal, discount_amount: 0, discount_percent: 0,
      taxable_amount: lines.filter((line) => line.tax_amount > 0).reduce((sum, line) => sum + line.line_subtotal, 0),
      vat_amount: vat, wht_amount: 0, total_amount: total, amount_paid: 0, amount_due: total,
      department_id: null, notes: copay ? `Patient co-pay · visit ${input.visitId}` : `Insurance visit ${input.visitId}`,
      created_by: null, client_key: clientKey,
      commission_items: validItems.map((item) => ({ source_key: item.sourceKey ?? `${item.category}:${input.visitId}:${item.description}`, category: item.category, amount: item.total, description: item.description })),
    };
    return { invoice, lines };
  };
  const insurer = await toPayload(input.insurerContactId, input.insurerLines, false, input.insurerDueInDays ?? 0);
  const copay = input.copayContactId && input.patientCopayAmount > 0 && (input.copayLines?.length ?? 0) > 0
    ? await toPayload(input.copayContactId, input.copayLines ?? [], true, 0) : null;
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('create_insurance_visit_billing', {
    p_business_id: input.businessId, p_visit_id: input.visitId,
    p_insurer_invoice: insurer.invoice, p_insurer_lines: insurer.lines,
    p_copay_invoice: copay?.invoice ?? null, p_copay_lines: copay?.lines ?? null,
    p_finalize_insurer: true,
    p_claim: {
      patient_id: input.patientId, provider_id: input.providerId,
      policy_number: input.policyNumber ?? null, member_id: input.memberId ?? null,
      pre_auth_code: input.preAuthCode ?? null, total_bill_amount: input.totalBillAmount,
      patient_copay_amount: input.patientCopayAmount, insurer_claim_amount: input.insurerClaimAmount,
      items: input.claimItems,
    },
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('invoice' in data) || !('claim' in data)) {
    throw new Error('Atomic insurance billing returned an invalid result.');
  }
  const result = data as { invoice: { invoice?: Record<string, unknown> }; copay_invoice: { invoice?: Record<string, unknown> } | null; claim: Record<string, unknown> };
  const normalize = (record: Record<string, unknown> | undefined, fallback: typeof insurer): CreatedInvoice => {
    if (!record || typeof record.id !== 'string') throw new Error('Atomic billing returned an invoice without an id.');
    return { invoiceId: record.id, invoiceNumber: String(record.invoice_number ?? fallback.invoice.invoice_number), total: roundMoney(toNumber(record.total_amount, Number(fallback.invoice.total_amount))) };
  };
  return {
    invoice: normalize(result.invoice.invoice, insurer),
    copayInvoice: result.copay_invoice ? normalize(result.copay_invoice.invoice, copay ?? insurer) : null,
    claim: normalizeClaim(result.claim as Partial<InsuranceClaim>),
  };
}

export interface FinalizeAndPayVisitInvoiceInput {
  businessId: string;
  visitId: string;
  invoiceId: string;
  amount: number;
  currency: string;
  paymentMethod:
    | 'cash'
    | 'bank_transfer'
    | 'airtel_money'
    | 'tnm_mpamba'
    | 'mobile_money'
    | 'card'
    | 'cheque'
    | 'other';
  paymentDate?: string;
  reference?: string | null;
  bankAccountId?: string | null;
  createdBy?: string | null;
  markVisitCompleted?: boolean;
  /** Caller-supplied UUID idempotency key (reused on retry, rotated on success). */
  clientKey?: string;
}

function isVisitInvoiceRpcMissingError(error: unknown, rpcName: string): boolean {
  const code = (error as { code?: string } | null)?.code ?? '';
  const message = (error as { message?: string } | null)?.message ?? '';
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    message.includes(`Could not find the function public.${rpcName}`)
  );
}

/**
 * Finalize a draft healthcare invoice out of `draft` into `sent` and post
 * its AR journal entry (`Dr Accounts Receivable / Cr Revenue`).
 */
export async function finalizeVisitInvoice(
  businessId: string,
  invoiceId: string,
): Promise<Record<string, unknown>> {
  const rpcClient = db as unknown as {
    rpc?: (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
  };

  if (typeof rpcClient.rpc === 'function') {
    const { data: rpcData, error: rpcError } = await rpcClient.rpc('finalize_visit_invoice', {
      p_business_id: businessId,
      p_invoice_id: invoiceId,
    });
    if (rpcError && !isVisitInvoiceRpcMissingError(rpcError, 'finalize_visit_invoice')) {
      throw rpcError;
    }
    if (
      !rpcError &&
      rpcData &&
      typeof rpcData === 'object' &&
      !Array.isArray(rpcData) &&
      'invoice' in rpcData &&
      (rpcData as { invoice?: unknown }).invoice &&
      typeof (rpcData as { invoice?: unknown }).invoice === 'object'
    ) {
      return (rpcData as { invoice: Record<string, unknown> }).invoice;
    }
  }

  const { data: invoiceRow, error: fetchError } = await db
    .from('invoices')
    .select('*')
    .eq('id', invoiceId)
    .eq('business_id', businessId)
    .single();
  if (fetchError) throw fetchError;
  if (!invoiceRow) throw new Error('Invoice not found.');

  let activeInvoice = invoiceRow as Record<string, unknown>;
  if (activeInvoice.status === 'draft') {
    const { data: sentInvoice, error: sentError } = await db
      .from('invoices')
      .update({ status: 'sent', updated_at: new Date().toISOString() })
      .eq('id', invoiceId)
      .eq('business_id', businessId)
      .select('*')
      .single();
    if (sentError) throw sentError;
    activeInvoice = (sentInvoice as Record<string, unknown>) ?? activeInvoice;

    try {
      await createInvoiceReceivableEntry(
        businessId,
        activeInvoice as unknown as Parameters<typeof createInvoiceReceivableEntry>[1],
        null,
        (activeInvoice.department_id as string | null) ?? null,
      );
    } catch (glErr) {
      // Fail closed: never leave a finalized invoice or proceed to payment when AR GL / period lock fails.
      await db
        .from('invoices')
        .update({ status: 'draft', updated_at: new Date().toISOString() })
        .eq('id', invoiceId)
        .eq('business_id', businessId)
        .eq('status', 'sent');
      throw glErr;
    }
  }

  return activeInvoice;
}

/**
 * Finalize a draft healthcare invoice (posting Dr AR / Cr Revenue), record
 * payment atomically via `finalize_and_pay_visit_invoice` (or `record_invoice_payment`
 * when the composite RPC is not yet deployed), and advance the patient visit to
 * `completed` when settled.
 */
export async function finalizeAndPayVisitInvoice(
  input: FinalizeAndPayVisitInvoiceInput,
): Promise<{
  invoiceId: string;
  status: string;
  amountPaid: number;
  amountDue: number;
  visitCompleted: boolean;
}> {
  const amount = roundMoney(toNumber(input.amount));
  if (amount <= 0) throw new Error('Payment amount must be greater than zero.');

  const paymentDate = input.paymentDate ?? new Date().toISOString().slice(0, 10);
  const resolvedMethod: 'cash' | 'bank_transfer' | 'cheque' | 'airtel_money' | 'tnm_mpamba' | 'card' | 'other' =
    input.paymentMethod === 'mobile_money' ? 'airtel_money' : input.paymentMethod;
  const rawKey = input.clientKey?.trim();
  const clientKey = rawKey
    ? (isUuid(rawKey) ? rawKey : deriveClientKey(rawKey, 0))
    : newSaveClientKey();

  const paymentPayload = {
    business_id: input.businessId,
    invoice_id: input.invoiceId,
    payment_date: paymentDate,
    amount,
    currency: input.currency,
    exchange_rate: 1,
    original_currency: input.currency,
    original_amount: amount,
    functional_currency: input.currency,
    functional_amount: amount,
    rate_date: paymentDate,
    rate_is_stale: false,
    payment_method: resolvedMethod,
    reference: input.reference ?? null,
    bank_account_id: input.bankAccountId ?? null,
    created_by: input.createdBy ?? null,
  };

  const rpcClient = db as unknown as {
    rpc?: (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
  };

  if (typeof rpcClient.rpc === 'function') {
    const { data: rpcData, error: rpcError } = await rpcClient.rpc(
      'finalize_and_pay_visit_invoice',
      {
        p_business_id: input.businessId,
        p_visit_id: input.visitId,
        p_invoice_id: input.invoiceId,
        p_payment: paymentPayload,
        p_client_key: clientKey,
        p_mark_visit_completed: input.markVisitCompleted !== false,
      },
    );
    if (
      rpcError &&
      !isVisitInvoiceRpcMissingError(rpcError, 'finalize_and_pay_visit_invoice')
    ) {
      throw rpcError;
    }
    if (
      !rpcError &&
      rpcData &&
      typeof rpcData === 'object' &&
      !Array.isArray(rpcData) &&
      'invoice_id' in rpcData
    ) {
      const result = rpcData as {
        invoice_id?: unknown;
        status?: unknown;
        amount_paid?: unknown;
        amount_due?: unknown;
        visit_completed?: unknown;
      };
      return {
        invoiceId: String(result.invoice_id ?? input.invoiceId),
        status: String(result.status ?? 'paid'),
        amountPaid: roundMoney(toNumber(result.amount_paid, amount)),
        amountDue: roundMoney(toNumber(result.amount_due, 0)),
        visitCompleted: Boolean(result.visit_completed),
      };
    }
  }

  await finalizeVisitInvoice(input.businessId, input.invoiceId);

  const paymentResult = await repos.invoice.recordPayment(paymentPayload, clientKey);

  const updatedStatus = String(paymentResult.invoice.status ?? 'paid');
  const amountDue = roundMoney(toNumber(paymentResult.invoice.amount_due, 0));
  const amountPaid = roundMoney(toNumber(paymentResult.invoice.amount_paid, amount));
  const shouldComplete =
    input.markVisitCompleted !== false && (updatedStatus === 'paid' || amountDue <= 0.01);

  if (shouldComplete) {
    await db
      .from('patient_visits')
      .update({
        stage: 'completed',
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', input.visitId)
      .eq('business_id', input.businessId);
  }

  return {
    invoiceId: input.invoiceId,
    status: updatedStatus,
    amountPaid,
    amountDue,
    visitCompleted: shouldComplete,
  };
}

// ── Longitudinal patient clinical history ───────────────────────────────────

export interface PatientClinicalHistoryEntry {
  visit: PatientVisit;
  consultation: ConsultationRecord | null;
  prescriptions: PrescriptionRecord[];
  labOrders: LabOrderRecord[];
  radiologyOrders: Array<{
    id: string;
    status: string;
    clinical_indication?: string | null;
    created_at?: string;
    items?: Array<{
      id: string;
      procedure_name: string;
      modality?: string | null;
      findings?: string | null;
      impression?: string | null;
      image_url?: string | null;
      status?: string | null;
    }>;
  }>;
  procedureOrders: Array<{
    id: string;
    procedure_name: string;
    status: string;
    notes?: string | null;
    created_at?: string;
  }>;
}

/** Fetch longitudinal clinical history (prior visits, SOAP notes, Rx, Lab, Radiology, Procedures) for a patient. */
export async function getPatientVisitHistory(
  businessId: string,
  patientId: string,
  excludeVisitId?: string,
  limit = 12,
): Promise<PatientClinicalHistoryEntry[]> {
  if (!businessId || !patientId) return [];

  const { data: visitRows, error } = await db
    .from('patient_visits')
    .select('*')
    .eq('business_id', businessId)
    .eq('patient_id', patientId)
    .order('visit_date', { ascending: false })
    .limit(limit + 1);

  if (error) throw error;

  const visits = ((visitRows ?? []) as PatientVisit[]).filter(
    (v) => v.id && v.id !== excludeVisitId,
  ).slice(0, limit);
  if (visits.length === 0) return [];

  const visitIds = visits.map((v) => v.id as string);
  const [
    { data: consultRows },
    { data: rxRows },
    { data: labRows },
    { data: radRows },
    { data: procRows },
  ] = await Promise.all([
    db.from('clinical_consultations').select('*').eq('business_id', businessId).in('visit_id', visitIds),
    db
      .from('prescriptions')
      .select('*, items:prescription_items(*)')
      .eq('business_id', businessId)
      .in('visit_id', visitIds),
    db
      .from('lab_orders')
      .select('*, items:lab_order_items(*)')
      .eq('business_id', businessId)
      .in('visit_id', visitIds),
    db
      .from('radiology_orders')
      .select('*, items:radiology_order_items(*)')
      .eq('business_id', businessId)
      .in('visit_id', visitIds),
    db
      .from('clinical_procedure_orders')
      .select('*')
      .eq('business_id', businessId)
      .in('visit_id', visitIds),
  ]);

  const consultByVisit = new Map<string, ConsultationRecord>();
  for (const row of (consultRows ?? []) as ConsultationRecord[]) {
    if (row.visit_id) consultByVisit.set(row.visit_id, row);
  }
  const rxByVisit = new Map<string, PrescriptionRecord[]>();
  for (const row of (rxRows ?? []) as PrescriptionRecord[]) {
    const arr = rxByVisit.get(row.visit_id) ?? [];
    arr.push(row);
    rxByVisit.set(row.visit_id, arr);
  }
  const labByVisit = new Map<string, LabOrderRecord[]>();
  for (const row of (labRows ?? []) as LabOrderRecord[]) {
    const arr = labByVisit.get(row.visit_id) ?? [];
    arr.push(row);
    labByVisit.set(row.visit_id, arr);
  }
  const radByVisit = new Map<string, PatientClinicalHistoryEntry['radiologyOrders']>();
  for (const row of (radRows ?? []) as Array<PatientClinicalHistoryEntry['radiologyOrders'][number] & { visit_id?: string }>) {
    const vid = row.visit_id ?? '';
    if (!vid) continue;
    const arr = radByVisit.get(vid) ?? [];
    arr.push(row);
    radByVisit.set(vid, arr);
  }
  const procByVisit = new Map<string, PatientClinicalHistoryEntry['procedureOrders']>();
  for (const row of (procRows ?? []) as Array<PatientClinicalHistoryEntry['procedureOrders'][number] & { visit_id?: string }>) {
    const vid = row.visit_id ?? '';
    if (!vid) continue;
    const arr = procByVisit.get(vid) ?? [];
    arr.push(row);
    procByVisit.set(vid, arr);
  }

  return visits.map((visit) => {
    const vid = visit.id as string;
    return {
      visit,
      consultation: consultByVisit.get(vid) ?? null,
      prescriptions: rxByVisit.get(vid) ?? [],
      labOrders: labByVisit.get(vid) ?? [],
      radiologyOrders: radByVisit.get(vid) ?? [],
      procedureOrders: procByVisit.get(vid) ?? [],
    };
  });
}

// ── Appointment scheduling & Doctor calendar ────────────────────────────────

export async function listHealthcareAppointments(
  businessId: string,
  options?: { date?: string; doctorId?: string },
): Promise<import('@/types/healthcare').HealthcareAppointment[]> {
  if (!businessId) return [];
  let query = db
    .from('healthcare_appointments')
    .select('*, patient:patients(id, mrn, first_name, last_name, phone, billing_type)')
    .eq('business_id', businessId)
    .order('appointment_date', { ascending: true })
    .order('start_time', { ascending: true });

  if (options?.date) query = query.eq('appointment_date', options.date);
  if (options?.doctorId) query = query.eq('doctor_id', options.doctorId);

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as unknown as import('@/types/healthcare').HealthcareAppointment[];
}

export async function createHealthcareAppointment(input: {
  businessId: string;
  branchId?: string | null;
  patientId: string;
  doctorId?: string | null;
  departmentId?: string | null;
  appointmentDate: string;
  startTime: string;
  endTime?: string | null;
  visitType?: VisitType;
  reason?: string | null;
  notes?: string | null;
  reminderChannel?: 'none' | 'sms' | 'whatsapp';
  createdBy?: string | null;
}): Promise<import('@/types/healthcare').HealthcareAppointment> {
  const { data, error } = await db
    .from('healthcare_appointments')
    .insert({
      business_id: input.businessId,
      ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
      patient_id: input.patientId,
      doctor_id: input.doctorId ?? null,
      department_id: input.departmentId ?? null,
      appointment_date: input.appointmentDate,
      start_time: input.startTime,
      end_time: input.endTime ?? null,
      visit_type: input.visitType ?? 'in_person',
      status: 'scheduled',
      reason: input.reason?.trim() || null,
      notes: input.notes?.trim() || null,
      reminder_channel: input.reminderChannel ?? 'none',
      created_by: input.createdBy ?? null,
    })
    .select('*, patient:patients(id, mrn, first_name, last_name, phone, billing_type)')
    .single();
  if (error) throw error;
  return data as unknown as import('@/types/healthcare').HealthcareAppointment;
}

export async function updateHealthcareAppointmentStatus(
  businessId: string,
  appointmentId: string,
  status: import('@/types/healthcare').AppointmentStatus,
  extra?: { reminderSentAt?: string | null; visitId?: string | null },
): Promise<void> {
  const patch: UpdateDto<'healthcare_appointments'> = {
    status,
    updated_at: new Date().toISOString(),
  };
  if (extra?.reminderSentAt !== undefined) patch.reminder_sent_at = extra.reminderSentAt;
  if (extra?.visitId !== undefined) patch.visit_id = extra.visitId;
  const { error } = await db
    .from('healthcare_appointments')
    .update(patch)
    .eq('id', appointmentId)
    .eq('business_id', businessId);
  if (error) throw error;
}

export async function rescheduleHealthcareAppointment(input: {
  businessId: string;
  appointmentId: string;
  appointmentDate: string;
  startTime: string;
  endTime?: string | null;
  doctorId?: string | null;
  reason?: string | null;
}): Promise<import('@/types/healthcare').HealthcareAppointment> {
  if (!input.businessId || !input.appointmentId) {
    throw new Error('Business and appointment identifiers are required.');
  }
  if (!input.appointmentDate || !input.startTime) {
    throw new Error('Appointment date and time are required.');
  }

  const patch: UpdateDto<'healthcare_appointments'> = {
    appointment_date: input.appointmentDate,
    start_time: input.startTime,
    end_time: input.endTime ?? null,
    status: 'scheduled',
    updated_at: new Date().toISOString(),
  };
  if (input.doctorId !== undefined) patch.doctor_id = input.doctorId || null;
  if (input.reason !== undefined) patch.reason = input.reason?.trim() || null;

  const { data, error } = await db
    .from('healthcare_appointments')
    .update(patch)
    .eq('id', input.appointmentId)
    .eq('business_id', input.businessId)
    .in('status', ['scheduled', 'confirmed', 'no_show'])
    .select('*, patient:patients(id, mrn, first_name, last_name, phone, billing_type)')
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    throw new Error('Only scheduled, confirmed, or no-show appointments can be rescheduled.');
  }
  return data as unknown as import('@/types/healthcare').HealthcareAppointment;
}

/** Auto check-in a scheduled appointment: creates a live patient visit and marks checked_in. */
export async function checkInAppointment(
  appointment: import('@/types/healthcare').HealthcareAppointment,
  branchId?: string | null,
): Promise<PatientVisit> {
  if (!appointment.business_id || !appointment.id) {
    throw new Error('Business and appointment identifiers are required.');
  }
  if (!['scheduled', 'confirmed', 'checked_in'].includes(appointment.status)) {
    throw new Error(`Cannot check in an appointment with status "${appointment.status}".`);
  }
  const resolvedBranchId = appointment.branch_id ?? branchId ?? await getAssignedHealthcareBranchId(appointment.business_id);
  const meetingUrl =
    appointment.visit_type === 'telemedicine'
      ? buildTelemedicineRoomUrl(appointment.business_id, appointment.id)
      : null;
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('check_in_appointment', {
    p_business_id: appointment.business_id,
    p_appointment_id: appointment.id,
    p_branch_id: resolvedBranchId,
    p_meeting_url: meetingUrl,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('id' in data)) {
    throw new Error('Appointment check-in did not return a visit.');
  }
  return data as unknown as PatientVisit;
}

/** Operational analytics payload for clinical diagnoses & visit turnaround times. */
export async function getHealthcareAnalyticsStats(businessId: string): Promise<{
  consults: Array<{ icd10_code?: string | null; diagnosis?: string | null }>;
  recentVisits: Array<{
    created_at?: string | null;
    triaged_at?: string | null;
    completed_at?: string | null;
    stage?: string | null;
  }>;
}> {
  const [{ data: consults, error: consultsError }, { data: recentVisits, error: visitsError }] = await Promise.all([
    db
      .from('clinical_consultations')
      .select('icd10_code, diagnosis')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
    db
      .from('patient_visits')
      .select('created_at, triaged_at, completed_at, stage')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(200),
  ]);
  if (consultsError) throw consultsError;
  if (visitsError) throw visitsError;
  return {
    consults: (consults ?? []) as Array<{ icd10_code?: string | null; diagnosis?: string | null }>,
    recentVisits: (recentVisits ?? []) as Array<{
      created_at?: string | null;
      triaged_at?: string | null;
      completed_at?: string | null;
      stage?: string | null;
    }>,
  };
}

// ── Dashboard counters ──────────────────────────────────────────────────────

export interface QueueCounters {
  registered: number;
  triaged: number;
  with_doctor: number;
  in_lab: number;
  at_pharmacy: number;
  in_billing: number;
  completed: number;
}

export function countVisitsByStage(visits: readonly PatientVisit[]): QueueCounters {
  const counters: QueueCounters = {
    registered: 0,
    triaged: 0,
    with_doctor: 0,
    in_lab: 0,
    at_pharmacy: 0,
    in_billing: 0,
    completed: 0,
  };
  for (const visit of visits) {
    if (visit.stage in counters) counters[visit.stage as keyof QueueCounters] += 1;
  }
  return counters;
}
