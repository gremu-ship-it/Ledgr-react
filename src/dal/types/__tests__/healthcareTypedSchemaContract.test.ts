import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchAiData } from '@/lib/ai/context';
import { getHealthcarePlatformDashboard } from '@/services/healthcareDashboardService';
import { checkInAppointment } from '@/services/healthcareService';

const REPO_ROOT = resolve(__dirname, '../../../..');

const HEALTHCARE_TABLES = [
  'patients',
  'patient_visits',
  'clinical_consultations',
  'prescriptions',
  'prescription_items',
  'dispensation_records',
  'medication_batches',
  'lab_orders',
  'lab_specimens',
  'lab_order_items',
  'radiology_orders',
  'radiology_order_items',
  'clinical_procedure_orders',
  'hospital_wards',
  'hospital_beds',
  'patient_admissions',
  'bed_allocations',
  'inpatient_care_logs',
  'insurance_providers',
  'insurance_claims',
  'insurance_claim_items',
  'doctor_fee_contracts',
  'doctor_fee_earnings',
  'healthcare_appointments',
] as const;

const HEALTHCARE_SERVICE_FILES = [
  'src/services/healthcareService.ts',
  'src/services/healthcareDashboardService.ts',
  'src/services/healthcareCatalogueService.ts',
  'src/services/healthcareInventoryService.ts',
  'src/services/clinicalFlowService.ts',
  'src/services/doctorFeeService.ts',
  'src/services/inpatientService.ts',
  'src/services/insuranceService.ts',
  'src/services/labService.ts',
  'src/services/pharmacyService.ts',
  'src/services/radiologyService.ts',
  'src/services/telemedicineService.ts',
  'src/lib/ai/context.ts',
] as const;

function captureFetch(
  responder: (req: { pathname: string; method: string; searchParams: URLSearchParams; body: unknown }) => {
    data?: unknown;
    count?: number | null;
  },
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const res = responder({ pathname: url.pathname, method, searchParams: url.searchParams, body });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (typeof res.count === 'number') {
      headers['Content-Range'] = `0-0/${res.count}`;
    }
    return new Response(JSON.stringify(res.data ?? []), { status: 200, headers });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

describe('WP-01: Typed Supabase schema & healthcare drift elimination', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('database.generated.ts defines every healthcare table and key RPCs', () => {
    const generated = readFileSync(resolve(REPO_ROOT, 'src/dal/types/database.generated.ts'), 'utf8');
    for (const table of HEALTHCARE_TABLES) {
      expect(generated, `Missing table ${table} in database.generated.ts`).toMatch(
        new RegExp(`^ {6}${table}: \\{`, 'm'),
      );
    }
    expect(generated).toMatch(/^ {6}dispense_prescription_item: \{/m);
    expect(generated).toMatch(/^ {6}next_admission_number: \{/m);
    expect(generated).toMatch(/^ {6}next_claim_number: \{/m);
    expect(generated).toMatch(/^ {6}next_specimen_barcode: \{/m);
    expect(generated).toMatch(/^ {6}can_access_healthcare_station: \{/m);
    expect(generated).toMatch(/^ {6}ai_context:/m);
  });

  it('no healthcare service or AI context strips Database typing from supabase', () => {
    for (const file of HEALTHCARE_SERVICE_FILES) {
      const src = readFileSync(resolve(REPO_ROOT, file), 'utf8');
      expect(src, `${file} must not cast supabase to untyped SupabaseClient`).not.toMatch(
        /supabase\s+as\s+unknown\s+as\s+(SupabaseClient|\{)/,
      );
    }
  });

  it('useHealthcareRealtime constrains tables to TableName and MedicalInventoryStation uses real tables', () => {
    const hookSrc = readFileSync(resolve(REPO_ROOT, 'src/hooks/useHealthcareRealtime.ts'), 'utf8');
    expect(hookSrc).not.toMatch(/tables:\s*readonly\s+string\[\]/);
    expect(hookSrc).toMatch(/TableName/);

    const stationSrc = readFileSync(resolve(REPO_ROOT, 'src/pages/healthcare/MedicalInventoryStation.tsx'), 'utf8');
    const match = /useHealthcareRealtime\(([^)]+)\)/.exec(stationSrc);
    expect(match?.[1]).not.toMatch(/['"]pharmacy['"]/);
    expect(match?.[1]).toMatch(/medication_batches|stock_movements/);
  });

  it('services send real schema column/table/status names over the wire', async () => {
    let checkInRpcArgs: Record<string, unknown> | null = null;
    const requestedTables: string[] = [];
    let doctorFeeSelect = '';
    let aiClaimsSelect = '';

    restore = captureFetch((req) => {
      if (req.pathname.includes('/rest/v1/rpc/check_in_appointment')) {
        checkInRpcArgs = (req.body ?? {}) as Record<string, unknown>;
        return { data: { id: 'visit-1', visit_number: 'VST-2026-0001' } };
      }
      if (req.pathname.includes('/rest/v1/rpc/ai_context')) {
        return {
          data: {
            generated_at: '2026-12-02T00:00:00Z',
            company: { id: 'biz-1', name: 'Clinic', currency: 'MWK', vat_registered: false, financial_year_start: '01-01' },
            kpis: {},
            monthlyTrend: [],
            overdueInvoices: [],
            topExpenses: [],
            topCustomers: [],
            concentration: {},
            anomalies: [],
            receivablesSchedule: [],
            payablesSchedule: [],
          },
        };
      }
      const table = req.pathname.split('/rest/v1/')[1] ?? '';
      if (table) requestedTables.push(table);

      if (table === 'businesses') {
        return { data: { operating_models: ['HEALTHCARE'] } };
      }
      if (table === 'patient_visits') {
        if (req.method === 'POST') return { data: { id: 'visit-1', visit_number: 'VST-2026-0001' } };
        if (req.method === 'PATCH') return { data: {} };
        return { data: [], count: 0 };
      }
      if (table === 'doctor_fee_earnings') {
        doctorFeeSelect = req.searchParams.get('select') ?? '';
        return {
          data: [
            {
              status: 'paid',
              earned_commission: 12000,
              consultation_amount: 15000,
              lab_amount: 0,
              radiology_amount: 0,
              procedure_amount: 0,
              accommodation_amount: 0,
            },
          ],
        };
      }
      if (table === 'hospital_beds') {
        return { data: [{ status: 'occupied' }, { status: 'available' }] };
      }
      if (table === 'insurance_claims') {
        aiClaimsSelect = req.searchParams.get('select') ?? '';
        return {
          data: [
            {
              status: 'under_review',
              insurer_claim_amount: 50000,
              approved_amount: 0,
              disallowance_amount: 0,
            },
          ],
        };
      }
      return { data: [], count: 0 };
    });

    await checkInAppointment({
      id: 'appt-1',
      business_id: 'biz-1',
      patient_id: 'pat-1',
      doctor_id: 'doc-1',
      appointment_date: '2026-12-02',
      start_time: '09:00',
      visit_type: 'outpatient',
      status: 'scheduled',
      branch_id: 'branch-1',
      reason: 'Persistent fever',
      reminder_channel: 'none',
      created_at: '2026-12-02T08:00:00Z',
      updated_at: '2026-12-02T08:00:00Z',
    });
    expect(checkInRpcArgs).toMatchObject({
      p_business_id: 'biz-1',
      p_appointment_id: 'appt-1',
      p_branch_id: 'branch-1',
    });
    expect(checkInRpcArgs).not.toHaveProperty('chief_complaint');

    const dashboard = await getHealthcarePlatformDashboard('biz-1', 30);
    expect(doctorFeeSelect).toContain('earned_commission');
    expect(doctorFeeSelect).not.toContain('net_doctor_fee');
    expect(dashboard.commissions.settledAmount).toBe(12000);

    const ai = await fetchAiData('biz-1');
    expect(requestedTables).toContain('hospital_beds');
    expect(requestedTables).not.toContain('ward_beds');
    expect(aiClaimsSelect).toContain('approved_amount');
    expect(aiClaimsSelect).not.toContain('insurer_approved_amount');
    expect(ai?.healthcare?.occupied_beds).toBe(1);
    expect(ai?.healthcare?.open_hmo_claims_count).toBe(1);
  });

  it('has deterministic DB type-generator script, CI drift check, and empty drift table', () => {
    expect(existsSync(resolve(REPO_ROOT, 'scripts/database/generate-db-types.mjs'))).toBe(true);
    const ci = readFileSync(resolve(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toMatch(/generate-db-types\.mjs\s+--check/);

    const driftDoc = readFileSync(resolve(REPO_ROOT, 'docs/audit/health-vertical/schema-drift.md'), 'utf8');
    const sec1 = driftDoc.split('## 2.')[0] ?? '';
    expect(sec1).not.toMatch(/\| \*\*P[012]\*\* \|/);
  });
});
