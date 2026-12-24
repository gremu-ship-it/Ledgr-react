import { supabase } from '@/lib/supabase';
import { getAssignedHealthcareBranchId } from '@/services/healthcareBranch';
import {
  type PatientVisit,
  type VisitStage,
} from '@/services/healthcareService';
import { buildTelemedicineRoomUrl } from '@/services/telemedicineService';
import { parseQueueToken } from '@/lib/healthcare/queue';
import { newSaveClientKey } from '@/services/quickSaveService';
import type {
  AcuityLevel,
  ClinicalProcedureOrder,
  TelemedicineStatus,
  VisitType,
} from '@/types/healthcare';

const db = supabase;

/** Acuity order used by the doctor, triage and flight boards. */
export const ACUITY_SEVERITY: Record<AcuityLevel, number> = {
  emergency: 0,
  urgent: 1,
  priority: 2,
  routine: 3,
};

export const ACUITY_LEVELS: readonly AcuityLevel[] = [
  'emergency',
  'urgent',
  'priority',
  'routine',
];

/** Visit columns added by the hospital flow migration. */
export interface ClinicalFlowVisit extends PatientVisit {
  queue_token?: string | null;
  acuity_level?: AcuityLevel | null;
  meeting_url?: string | null;
  telemedicine_status?: TelemedicineStatus | null;
  telemedicine_notes?: string | null;
  has_pending_lab?: boolean | null;
  has_pending_radiology?: boolean | null;
  has_pending_procedure?: boolean | null;
  results_ready_for_review?: boolean | null;
  results_ready_at?: string | null;
}

export interface NurseTriageVitals {
  systolic_bp?: number | null;
  diastolic_bp?: number | null;
  heart_rate?: number | null;
  temperature?: number | null;
  respiratory_rate?: number | null;
  oxygen_saturation?: number | null;
  weight_kg?: number | null;
  height_cm?: number | null;
  blood_sugar_mg_dl?: number | null;
}

export interface NurseTriageInput {
  visitId: string;
  businessId?: string;
  acuity: AcuityLevel;
  vitals: NurseTriageVitals;
  notes?: string | null;
  triagedBy?: string | null;
}

export interface CheckInPatientInput {
  patientId: string;
  branchId?: string | null;
  visitType?: VisitType | 'outpatient' | 'emergency' | 'follow_up' | 'routine_checkup';
  acuityLevel?: AcuityLevel | null;
  attendingDoctorId?: string | null;
  now?: Date;
}

export interface ClinicalProcedureOrderInput {
  businessId: string;
  visitId: string;
  patientId: string;
  doctorId: string;
  procedureName: string;
  procedureCode?: string | null;
  category?: ClinicalProcedureOrder['category'];
  unitPrice?: number;
  notes?: string | null;
}

// ── Pure helpers ────────────────────────────────────────────────────────────

export { formatQueueToken, parseQueueToken } from '@/lib/healthcare/queue';

/** Acuity rank (Emergency 0 … Routine 3) with unknown values last. */
export function acuityRank(acuity: AcuityLevel | string | null | undefined): number {
  if (!acuity) return 4;
  return ACUITY_SEVERITY[acuity as AcuityLevel] ?? 4;
}

/**
 * Emergency before Urgent before Priority before Routine. Within one acuity
 * level the earliest queue token wins, then the oldest registration.
 */
export function sortVisitsByAcuity<T extends {
  acuity_level?: AcuityLevel | string | null;
  queue_token?: string | null;
  created_at?: string | null;
}>(visits: readonly T[]): T[] {
  return [...visits].sort((left, right) => {
    const byAcuity = acuityRank(left.acuity_level) - acuityRank(right.acuity_level);
    if (byAcuity !== 0) return byAcuity;

    const leftToken = parseQueueToken(left.queue_token);
    const rightToken = parseQueueToken(right.queue_token);
    if (leftToken !== null || rightToken !== null) {
      if (leftToken === null) return 1;
      if (rightToken === null) return -1;
      if (leftToken !== rightToken) return leftToken - rightToken;
    }

    return String(left.created_at ?? '').localeCompare(String(right.created_at ?? ''));
  });
}

function todayIso(now: Date): string {
  return now.toISOString().slice(0, 10);
}

// ── Queue + reception ──────────────────────────────────────────────────────

/** Reserve the next Q-NNN token for today's queue. */
export async function generateQueueToken(
  businessId: string,
  now = new Date(),
  requestedBranchId?: string | null,
): Promise<string> {
  const branchId = requestedBranchId ?? (await getAssignedHealthcareBranchId(businessId));
  if (!branchId) throw new Error('A healthcare branch is required to allocate a queue token.');
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('next_healthcare_queue_token', {
    p_business_id: businessId,
    p_branch_id: branchId,
    p_visit_date: todayIso(now),
  });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('Queue-token allocation returned no token.');
  return data;
}

/**
 * Reception check-in: allocates the visit number and queue token, and creates
 * the Jitsi room up-front when the patient is booked for telemedicine.
 */
export async function checkInPatient(
  businessId: string,
  input: CheckInPatientInput,
): Promise<ClinicalFlowVisit> {
  if (!businessId) throw new Error('Business is required');
  if (!input.patientId) throw new Error('Patient is required');

  const now = input.now ?? new Date();
  const visitType = input.visitType ?? 'in_person';
  const { data: patient, error: patientError } = await db
    .from('patients')
    .select('branch_id')
    .eq('business_id', businessId)
    .eq('id', input.patientId)
    .single();
  if (patientError) throw patientError;
  const branchId = input.branchId ??
    (patient?.branch_id as string | null | undefined) ??
    (await getAssignedHealthcareBranchId(businessId));
  if (!branchId) throw new Error('A healthcare branch is required to check in a patient.');

  const meetingUrl = visitType === 'telemedicine'
    ? buildTelemedicineRoomUrl(businessId, newSaveClientKey())
    : null;
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('create_healthcare_visit', {
    p_business_id: businessId,
    p_patient_id: input.patientId,
    p_branch_id: branchId,
    p_visit_type: visitType,
    p_visit_date: todayIso(now),
    p_acuity_level: input.acuityLevel ?? null,
    p_attending_doctor_id: input.attendingDoctorId ?? null,
    p_meeting_url: meetingUrl,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('id' in data)) {
    throw new Error('Patient check-in did not return a visit.');
  }
  return data as ClinicalFlowVisit;
}

/** All visits still moving through the hospital, newest first. */
export async function listClinicalFlowVisits(
  businessId: string,
): Promise<ClinicalFlowVisit[]> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .not('stage', 'in', '(completed,cancelled)')
    .order('created_at', { ascending: false })
    .limit(300);

  if (error) throw error;
  return (data ?? []) as unknown as ClinicalFlowVisit[];
}

/** Today's reception queue, acuity-sorted. */
export async function listReceptionQueue(
  businessId: string,
  now = new Date(),
): Promise<ClinicalFlowVisit[]> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .eq('visit_date', todayIso(now))
    .in('stage', ['registered', 'triaged'])
    .order('created_at', { ascending: true })
    .limit(200);

  if (error) throw error;
  return sortVisitsByAcuity(
    (data ?? []) as unknown as ClinicalFlowVisit[],
  );
}

/**
 * The patient's most recent open visit today (any stage that has not
 * completed or been cancelled). Used by the add-to-queue picker to stop a
 * patient who is already waiting from being checked in twice.
 */
export async function findOpenVisitToday(
  businessId: string,
  patientId: string,
  now = new Date(),
): Promise<ClinicalFlowVisit | null> {
  const { data, error } = await db
    .from('patient_visits')
    .select('*, patient:patients(*)')
    .eq('business_id', businessId)
    .eq('patient_id', patientId)
    .eq('visit_date', todayIso(now))
    .not('stage', 'in', '(completed,cancelled)')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return (data as unknown as ClinicalFlowVisit | null) ?? null;
}

// ── Nurse triage ───────────────────────────────────────────────────────────

function normalizeTriageInput(
  visitIdOrInput: string | NurseTriageInput,
  maybeInput?: NurseTriageInput,
): NurseTriageInput {
  if (typeof visitIdOrInput === 'string') {
    if (!maybeInput) throw new Error('Triage details are required');
    return { ...maybeInput, visitId: visitIdOrInput };
  }
  return visitIdOrInput;
}

/**
 * Persist acuity + vitals and move the visit to `triaged`. The doctor station
 * reads the acuity column to sort its queue Emergency → Routine.
 */
export async function submitNurseTriage(
  input: NurseTriageInput,
): Promise<ClinicalFlowVisit>;
export async function submitNurseTriage(
  visitId: string,
  input: NurseTriageInput,
): Promise<ClinicalFlowVisit>;
export async function submitNurseTriage(
  visitIdOrInput: string | NurseTriageInput,
  maybeInput?: NurseTriageInput,
): Promise<ClinicalFlowVisit> {
  const input = normalizeTriageInput(visitIdOrInput, maybeInput);
  if (!input.visitId) throw new Error('Visit is required');
  if (!ACUITY_LEVELS.includes(input.acuity)) throw new Error('Select an acuity level');

  const vitals = input.vitals ?? {};
  const hasVital = Object.values(vitals).some(
    (value) => value !== null && value !== undefined && value !== '',
  );
  if (!hasVital) throw new Error('Record at least one vital sign');

  let businessId = input.businessId;
  if (!businessId) {
    const { data: visit, error: visitError } = await db.from('patient_visits')
      .select('business_id').eq('id', input.visitId).single();
    if (visitError) throw visitError;
    businessId = String((visit as { business_id?: string } | null)?.business_id ?? '');
  }
  if (!businessId) throw new Error('Business is required');

  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('record_healthcare_triage', {
    p_business_id: businessId,
    p_visit_id: input.visitId,
    p_acuity: input.acuity,
    p_vitals: {
      systolic_bp: vitals.systolic_bp ?? null,
      diastolic_bp: vitals.diastolic_bp ?? null,
      heart_rate: vitals.heart_rate ?? null,
      temperature: vitals.temperature ?? null,
      respiratory_rate: vitals.respiratory_rate ?? null,
      oxygen_saturation: vitals.oxygen_saturation ?? null,
      weight_kg: vitals.weight_kg ?? null,
      height_cm: vitals.height_cm ?? null,
      blood_sugar_mg_dl: vitals.blood_sugar_mg_dl ?? null,
    },
    p_notes: input.notes?.trim() || null,
    p_triaged_by: input.triagedBy ?? null,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Triage submission returned no visit.');
  }
  return data as ClinicalFlowVisit;
}

// ── Diagnostic loop-back ───────────────────────────────────────────────────


/**
 * After a lab or scan is completed, check the other track. Once neither track
 * has an open order the patient loops back to the doctor with
 * `stage='results_review'` and `results_ready_for_review=true`.
 *
 * Returns true when the visit was looped back.
 */
export async function checkAndTriggerResultsReview(
  visitId: string,
  businessId?: string,
  options: { labAlreadyComplete?: boolean } = {},
): Promise<boolean> {
  void options;
  let tenantId = businessId;
  if (!tenantId) {
    const { data: visit, error } = await db
      .from('patient_visits')
      .select('id, business_id')
      .eq('id', visitId)
      .single();
    if (error) throw error;
    tenantId = (visit as { business_id?: string } | null)?.business_id;
  }
  if (!tenantId) throw new Error('Patient visit not found');
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('reconcile_healthcare_visit_diagnostics', {
    p_business_id: tenantId,
    p_visit_id: visitId,
  });
  if (error) throw error;
  return Boolean((data as { results_ready_for_review?: unknown } | null)?.results_ready_for_review);
}

/** Doctor acknowledges the loop-back and resumes the consultation. */
export async function markResultsReviewed(
  businessId: string,
  visitId: string,
  nextStage: VisitStage = 'with_doctor',
): Promise<ClinicalFlowVisit> {
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('review_healthcare_visit_results', {
    p_business_id: businessId,
    p_visit_id: visitId,
    p_next_stage: nextStage,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Results review returned no visit.');
  }
  return data as ClinicalFlowVisit;
}

// ── Treatment-room procedures ──────────────────────────────────────────────

export async function createClinicalProcedureOrder(input: ClinicalProcedureOrderInput): Promise<ClinicalProcedureOrder> {
  if (!input.procedureName.trim()) throw new Error('Procedure name is required');
  const { data, error } = await (db as unknown as { rpc: (name: string, args: Record<string, unknown>) => Promise<{data: unknown; error: unknown}> }).rpc('create_clinical_procedure_order', {
    p_business_id: input.businessId, p_visit_id: input.visitId, p_patient_id: input.patientId, p_doctor_id: input.doctorId,
    p_procedure_name: input.procedureName.trim(), p_procedure_code: input.procedureCode ?? null,
    p_category: input.category ?? 'other', p_unit_price: Number(input.unitPrice ?? 0) || 0, p_notes: input.notes ?? null,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object') throw new Error('Procedure order creation returned no order.');
  return data as ClinicalProcedureOrder;
}

export async function listVisitProcedureOrders(
  businessId: string,
  visitId: string,
): Promise<ClinicalProcedureOrder[]> {
  const { data, error } = await db
    .from('clinical_procedure_orders')
    .select('*')
    .eq('business_id', businessId)
    .eq('visit_id', visitId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data ?? []) as unknown as ClinicalProcedureOrder[];
}

export async function completeClinicalProcedureOrder(businessId: string, procedureId: string, performedBy?: string | null): Promise<ClinicalProcedureOrder> {
  const { data, error } = await (db as unknown as { rpc: (name: string, args: Record<string, unknown>) => Promise<{data: unknown; error: unknown}> }).rpc('complete_clinical_procedure_order', {
    p_business_id: businessId, p_procedure_id: procedureId, p_performed_by: performedBy ?? null,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object') throw new Error('Procedure completion returned no order.');
  return data as ClinicalProcedureOrder;
}
