import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  advanceVisitStage,
  buildBillItems,
  calculateBmi,
  checkInAppointment,
  checkInPatientVisit,
  computeBillTotals,
  createInsuranceVisitBilling,
  createInvoiceForVisit,
  describeAllergyWarnings,
  finalizeAndPayVisitInvoice,
  findAllergyWarnings,
  formatMrn,
  generateNextMrn,
  getPatientVisitBill,
  getVisitLabOrders,
  getVisitLabResults,
  mrnPrefix,
  nextSequenceNumber,
  recordTriageVitals,
  rescheduleHealthcareAppointment,
  saveConsultation,
  saveVisitLabOrder,
  saveVisitPrescription,
  signConsultation,
  addConsultationAddendum,
  updatePatient,
} from '../healthcareService';

/**
 * A tiny PostgREST-compatible chain. Every handler receives the operation and
 * the values passed to insert/update so a test can decide what each table
 * returns without standing up a database.
 */
const hc = vi.hoisted(() => ({
  handlers: new Map<string, (operation: string, values: unknown) => { data?: unknown; error?: unknown }>(),
  rpcResult: { data: null as unknown, error: null as unknown },
  invoiceRpcResult: { data: null as unknown, error: null as unknown },
  insuranceRpcResult: { data: null as unknown, error: null as unknown },
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcOverrides: new Map<string, { data: unknown; error: unknown }>(),
  calls: [] as Array<{
    table: string;
    operation: string;
    values: unknown;
    filters: Array<[string, unknown[]]>;
  }>,
}));

vi.mock('@/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    let operation = 'select';
    let values: unknown = null;
    const filters: Array<[string, unknown[]]> = [];

    const resolve = () => {
      hc.calls.push({ table, operation, values, filters });
      const handler = hc.handlers.get(table);
      if (handler) return handler(operation, values);
      if (table === 'business_users') return { data: { branch_id: 'branch-1', role: 'owner', clinical_role: null }, error: null };
      if (table === 'branches') return { data: [{ id: 'branch-1' }], error: null };
      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {};
    const passthrough = (name: string) => (...args: unknown[]) => {
      filters.push([name, args]);
      return builder;
    };

    Object.assign(builder, {
      select: passthrough('select'),
      insert: (input: unknown) => {
        operation = 'insert';
        values = input;
        return builder;
      },
      update: (input: unknown) => {
        operation = 'update';
        values = input;
        return builder;
      },
      upsert: (input: unknown) => {
        operation = 'upsert';
        values = input;
        return builder;
      },
      delete: () => {
        operation = 'delete';
        return builder;
      },
      eq: passthrough('eq'),
      neq: passthrough('neq'),
      in: passthrough('in'),
      ilike: passthrough('ilike'),
      or: passthrough('or'),
      is: passthrough('is'),
      not: passthrough('not'),
      order: passthrough('order'),
      limit: passthrough('limit'),
      single: () => Promise.resolve(resolve()),
      maybeSingle: () => Promise.resolve(resolve()),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve(resolve()).then(onFulfilled, onRejected),
    });

    return builder;
  };

  return { supabase: {
    from: makeBuilder,
    auth: { getUser: async () => ({ data: { user: { id: 'doctor-1' } }, error: null }) },
    rpc: (name: string, args: Record<string, unknown>) => {
      hc.rpcCalls.push({ name, args });
      const override = hc.rpcOverrides.get(name);
      if (override) return Promise.resolve(override);
      if (name === 'next_patient_mrn') return Promise.resolve(hc.rpcResult.data !== null ? hc.rpcResult : { data: 'PAT-2026-0001', error: null });
      if (name === 'next_patient_visit_number') return Promise.resolve({ data: 'VST-2026-0005', error: null });
      if (name === 'next_healthcare_queue_token') return Promise.resolve({ data: 'Q-007', error: null });
      if (name === 'check_in_appointment') return Promise.resolve(hc.rpcResult);
      if (name === 'create_visit_invoice') return Promise.resolve(hc.invoiceRpcResult);
      if (name === 'create_insurance_visit_billing') return Promise.resolve(hc.insuranceRpcResult);
      if (name === 'save_visit_prescription' || name === 'save_visit_lab_order') return Promise.resolve({ data: null, error: null });
      return Promise.resolve({ data: null, error: null });
    },
  } };
});

const { reserveInvoiceNumber, createInvoiceWithLines, recordInvoicePayment } = vi.hoisted(() => ({
  reserveInvoiceNumber: vi.fn(async () => 'INV-0042'),
  createInvoiceWithLines: vi.fn<
    (
      invoice: Record<string, unknown>,
      lines: Array<Record<string, unknown>>,
      clientKey?: string,
    ) => Promise<{
      invoice: Record<string, unknown>;
      lines: Array<Record<string, unknown>>;
    }>
  >(async (invoice, lines) => ({
    invoice: {
      id: 'invoice-1',
      invoice_number: invoice.invoice_number ?? 'INV-0042',
      total_amount: invoice.total_amount ?? 0,
      ...invoice,
    },
    lines,
  })),
  recordInvoicePayment: vi.fn<
    (payment: unknown, clientKey?: string) => Promise<{
      payment: { id: string; invoice_id: string; amount: number };
      invoice: { id: string; status: string; amount_paid: number; amount_due: number };
      journalEntryId: string;
      idempotent: boolean;
    }>
  >(async () => ({
    payment: { id: 'pay-1', invoice_id: 'inv-1', amount: 50 },
    invoice: { id: 'inv-1', status: 'partially_paid', amount_paid: 50, amount_due: 80 },
    journalEntryId: 'je-1',
    idempotent: false,
  })),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    business: {
      reserveNextInvoiceNumber: reserveInvoiceNumber,
    },
    invoice: {
      createWithLines: createInvoiceWithLines,
      recordPayment: recordInvoicePayment,
    },
  },
}));

const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const VISIT_ID = '33333333-3333-4333-8333-333333333333';

const BASE_PATIENT = {
  id: PATIENT_ID,
  business_id: BUSINESS_ID,
  mrn: 'PAT-2026-0001',
  first_name: 'Jane',
  last_name: 'Banda',
  billing_type: 'insurance' as const,
  insurance_provider: 'MASM',
  allergies: ['Penicillin'],
};

function visitRow(overrides: Record<string, unknown> = {}) {
  return {
    id: VISIT_ID,
    business_id: BUSINESS_ID,
    patient_id: PATIENT_ID,
    visit_number: 'VST-2026-0001',
    visit_date: '2026-11-27',
    visit_type: 'outpatient',
    stage: 'registered',
    patient: BASE_PATIENT,
    ...overrides,
  };
}

beforeEach(() => {
  hc.handlers.clear();
  hc.calls.length = 0;
  hc.rpcCalls.length = 0;
  hc.rpcOverrides.clear();
  hc.rpcResult = { data: null, error: null };
  hc.invoiceRpcResult = { data: { invoice: { id: 'invoice-1', invoice_number: 'INV-0042', total_amount: 15000 } }, error: null };
  reserveInvoiceNumber.mockClear();
});

describe('queue stage advance guard', () => {
  it('requires discharge before advancing an admitted visit from the queue', async () => {
    hc.handlers.set('patient_visits', () => ({ data: { business_id: BUSINESS_ID }, error: null }));
    hc.rpcOverrides.set('advance_healthcare_visit_stage', {
      data: null, error: new Error('Discharge the patient through Admissions before advancing this visit.'),
    });
    await expect(advanceVisitStage(VISIT_ID, 'completed')).rejects.toThrow(/Discharge.*Admissions/);
    expect(hc.rpcCalls.at(-1)?.name).toBe('advance_healthcare_visit_stage');
  });

  it('blocks advancing beyond results review while diagnostics remain open', async () => {
    hc.handlers.set('patient_visits', () => ({ data: { business_id: BUSINESS_ID }, error: null }));
    hc.rpcOverrides.set('advance_healthcare_visit_stage', {
      data: null, error: new Error('Complete all open diagnostic and procedure orders before routing this visit onward.'),
    });
    await expect(advanceVisitStage(VISIT_ID, 'at_pharmacy')).rejects.toThrow(/Complete all open diagnostic/);
    expect(hc.rpcCalls.at(-1)?.name).toBe('advance_healthcare_visit_stage');
  });
});

describe('MRN and document numbering', () => {
  it('formats an MRN as PAT-YYYY-XXXX with four-digit padding', () => {
    expect(formatMrn(2026, 1)).toBe('PAT-2026-0001');
    expect(formatMrn(2026, 42)).toBe('PAT-2026-0042');
    expect(mrnPrefix(2031)).toBe('PAT-2031-');
  });

  it('increments the highest existing number and restarts at 0001 when empty', () => {
    expect(nextSequenceNumber('PAT-2026-', 'PAT-2026-0007')).toBe('PAT-2026-0008');
    expect(nextSequenceNumber('PAT-2026-', null)).toBe('PAT-2026-0001');
    expect(nextSequenceNumber('PAT-2026-', 'VST-2026-0031')).toBe('PAT-2026-0001');
    expect(nextSequenceNumber('PAT-2026-', 'PAT-2026-0999')).toBe('PAT-2026-1000');
  });

  it('generates the next MRN from the tenant maximum for the current year', async () => {
    hc.rpcResult = { data: 'PAT-2026-0008', error: null };
    const mrn = await generateNextMrn(BUSINESS_ID, new Date('2026-11-27T10:00:00Z'));
    expect(mrn).toBe('PAT-2026-0008');
    expect(hc.rpcCalls[0]).toMatchObject({ name: 'next_patient_mrn', args: { p_business_id: BUSINESS_ID, p_year: 2026 } });
  });

  it('starts a new tenant registry at PAT-YYYY-0001', async () => {
    hc.rpcResult = { data: 'PAT-2026-0001', error: null };
    await expect(generateNextMrn(BUSINESS_ID, new Date('2026-01-04T08:00:00Z')))
      .resolves.toBe('PAT-2026-0001');
  });
});

describe('visit check-in and triage', () => {
  it('registers a visit with the next number, tenant id and the registered stage', async () => {
    hc.handlers.set('patients', () => ({ data: { branch_id: 'branch-1' }, error: null }));
    hc.rpcOverrides.set('create_healthcare_visit', {
      data: visitRow({ visit_number: 'VST-2026-0005', queue_token: 'Q-007' }), error: null,
    });

    const visit = await checkInPatientVisit(
      BUSINESS_ID,
      PATIENT_ID,
      'outpatient',
      new Date('2026-11-27T09:15:00Z'),
    );

    expect(visit.visit_number).toBe('VST-2026-0005');
    expect(visit.stage).toBe('registered');
    expect(visit.patient?.mrn).toBe('PAT-2026-0001');

    const checkInRpc = hc.rpcCalls.find((call) => call.name === 'create_healthcare_visit');
    expect(checkInRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_patient_id: PATIENT_ID,
      p_branch_id: 'branch-1',
      p_visit_type: 'outpatient',
      p_visit_date: '2026-11-27',
    });
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'insert')).toBe(false);
  });

  it('records vitals and moves the visit to triaged with an audit timestamp', async () => {
    hc.handlers.set('patient_visits', () => ({ data: { business_id: BUSINESS_ID }, error: null }));

    await recordTriageVitals(
      VISIT_ID,
      {
        systolic_bp: 120,
        diastolic_bp: 80,
        temperature: 37.2,
        heart_rate: 72,
        oxygen_saturation: 98,
        weight_kg: 70,
        height_cm: 175,
      },
      'doctor-1',
    );

    const triageRpc = hc.rpcCalls.find((call) => call.name === 'record_healthcare_triage');
    expect(triageRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_visit_id: VISIT_ID,
      p_acuity: 'routine',
      p_vitals: {
        systolic_bp: 120,
        diastolic_bp: 80,
        temperature: 37.2,
        heart_rate: 72,
        oxygen_saturation: 98,
        weight_kg: 70,
        height_cm: 175,
      },
      p_triaged_by: 'doctor-1',
    });
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'update')).toBe(false);
  });

  it('derives BMI from weight and height without persisting it', () => {
    expect(calculateBmi(70, 175)).toBe(22.9);
    expect(calculateBmi('90', '180')).toBe(27.8);
    expect(calculateBmi(0, 175)).toBeNull();
    expect(calculateBmi(70, null)).toBeNull();
  });
});

describe('patient bill calculation', () => {
  it('sums the consultation fee, lab tests and prescription lines with no VAT', async () => {
    hc.handlers.set('patient_visits', () => ({ data: visitRow(), error: null }));
    hc.handlers.set('lab_orders', () => ({
      data: [
        {
          id: 'lab-1',
          status: 'completed',
          items: [
            { id: 'li-1', lab_order_id: 'lab-1', test_name: 'Full Blood Count (FBC)', unit_price: 8000 },
            { id: 'li-2', lab_order_id: 'lab-1', test_name: 'Malaria RDT', unit_price: 3000 },
          ],
        },
      ],
      error: null,
    }));
    hc.handlers.set('prescriptions', () => ({
      data: [
        {
          id: 'rx-1',
          status: 'pending',
          items: [
            {
              id: 'rxi-1',
              prescription_id: 'rx-1',
              medication_name: 'Amoxicillin',
              dosage: '500mg',
              frequency: 'TDS',
              duration_days: 5,
              quantity: 2,
              quantity_dispensed: 2,
              is_dispensed: true,
              unit_price: 1500,
            },
          ],
        },
      ],
      error: null,
    }));

    const bill = await getPatientVisitBill(VISIT_ID);

    expect(bill.patientName).toBe('Jane Banda');
    expect(bill.mrn).toBe('PAT-2026-0001');
    expect(bill.billingType).toBe('insurance');
    expect(bill.insuranceProvider).toBe('MASM');
    expect(bill.items).toHaveLength(4);
    expect(bill.items.filter((item) => item.category === 'laboratory')).toHaveLength(2);
    expect(bill.items.find((item) => item.category === 'pharmacy')?.total).toBe(3000);
    expect(bill.subtotal).toBe(15_000 + 8_000 + 3_000 + 3_000);
    expect(bill.tax).toBe(0);
    expect(bill.total).toBe(29_000);
  });

  it('aggregates radiology scans and treatment-room procedures into the visit bill', async () => {
    hc.handlers.set('patient_visits', () => ({ data: visitRow(), error: null }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));
    hc.handlers.set('radiology_orders', () => ({
      data: [
        {
          id: 'rad-1',
          status: 'completed',
          items: [
            {
              id: 'radi-1',
              radiology_order_id: 'rad-1',
              modality: 'xray',
              procedure_name: 'Chest X-Ray PA',
              unit_price: 25_000,
              status: 'completed',
            },
            {
              id: 'radi-2',
              radiology_order_id: 'rad-1',
              modality: 'ultrasound',
              procedure_name: 'Abdominal ultrasound',
              unit_price: 18_000,
              status: 'completed',
            },
          ],
        },
      ],
      error: null,
    }));
    hc.handlers.set('clinical_procedure_orders', () => ({
      data: [
        {
          id: 'proc-1',
          procedure_name: 'Wound suturing',
          unit_price: 12_000,
          status: 'completed',
        },
      ],
      error: null,
    }));

    const bill = await getPatientVisitBill(VISIT_ID);

    const radiology = bill.items.filter((item) => item.category === 'radiology');
    const procedures = bill.items.filter((item) => item.category === 'procedure');
    expect(radiology).toHaveLength(2);
    expect(radiology[0].description).toContain('Chest X-Ray PA');
    expect(radiology[0].description).toContain('XRAY');
    expect(procedures).toHaveLength(1);
    expect(procedures[0]).toMatchObject({ total: 12_000 });
    expect(bill.total).toBe(15_000 + 25_000 + 18_000 + 12_000);
  });

  it('adds one accommodation line per ward when the visit has an inpatient stay', async () => {
    hc.handlers.set('patient_visits', () => ({ data: visitRow(), error: null }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));
    hc.handlers.set('patient_admissions', () => ({
      data: {
        id: 'adm-1',
        business_id: BUSINESS_ID,
        visit_id: VISIT_ID,
        patient_id: PATIENT_ID,
        admission_number: 'ADM-2026-0007',
        status: 'discharged',
        admitted_at: '2026-01-01T08:00:00.000Z',
        discharged_at: '2026-01-05T08:00:00.000Z',
      },
      error: null,
    }));
    hc.handlers.set('bed_allocations', () => ({
      data: [
        {
          assigned_at: '2026-01-01T08:00:00.000Z',
          released_at: '2026-01-03T08:00:00.000Z',
          daily_rate_applied: '50000.00',
          bed: { bed_number: 'Bed 1', ward: { name: 'General Ward A', ward_type: 'general' } },
        },
        {
          assigned_at: '2026-01-03T08:00:00.000Z',
          released_at: '2026-01-05T08:00:00.000Z',
          daily_rate_applied: 80_000,
          bed: { bed_number: 'Bed 9', ward: { name: 'Private Wing', ward_type: 'private' } },
        },
      ],
      error: null,
    }));

    const bill = await getPatientVisitBill(VISIT_ID);
    const accommodation = bill.items.filter((item) => item.category === 'accommodation');

    expect(accommodation).toHaveLength(2);
    expect(accommodation[0]).toMatchObject({
      quantity: 2,
      unitPrice: 50_000,
      total: 100_000,
    });
    expect(accommodation[1]).toMatchObject({
      quantity: 2,
      unitPrice: 80_000,
      total: 160_000,
    });
    expect(accommodation[1].description).toContain('Private Wing');
    expect(bill.subtotal).toBe(15_000 + 260_000);
    expect(bill.total).toBe(275_000);
  });

  it('builds bill lines from raw clinical rows and rounds money to cents', () => {
    const items = buildBillItems({
      consultationFee: 15_000,
      labItems: [{ test_name: 'Urinalysis', unit_price: '5000.50' }],
      prescriptionItems: [
        {
          medication_name: 'Paracetamol',
          dosage: '1g',
          quantity: '3',
          quantity_dispensed: '3',
          unit_price: '250.25',
        },
        {
          medication_name: 'ORS',
          dosage: null,
          quantity: null,
          quantity_dispensed: 0,
          unit_price: null,
        },
      ],
    });

    expect(items.map((item) => item.category)).toEqual([
      'consultation',
      'laboratory',
      'pharmacy',
    ]);
    expect(items[2]).toMatchObject({ quantity: 3, unitPrice: 250.25, total: 750.75 });
    expect(computeBillTotals(items)).toEqual({
      subtotal: 20_751.25,
      tax: 0,
      total: 20_751.25,
    });
  });

  it('creates split insurance invoices and claim through one atomic RPC', async () => {
    hc.rpcCalls.length = 0;
    hc.insuranceRpcResult = { data: {
      invoice: { invoice: { id: 'ins-1', invoice_number: 'INV-I', total_amount: 90 } },
      copay_invoice: { invoice: { id: 'copay-1', invoice_number: 'INV-C', total_amount: 10 } },
      claim: { id: 'claim-1', business_id: BUSINESS_ID, visit_id: VISIT_ID, patient_id: 'patient-1', provider_id: 'provider-1', claim_number: 'CLM-1', status: 'submitted' },
    }, error: null };
    const result = await createInsuranceVisitBilling({
      businessId: BUSINESS_ID, visitId: VISIT_ID, patientId: 'patient-1', providerId: 'provider-1',
      insurerContactId: 'insurer-1', copayContactId: 'patient-contact', currency: 'MWK',
      insurerLines: [{ sourceKey: 'lab:1', description: 'Lab', category: 'laboratory', quantity: 1, unitPrice: 90, total: 90 }],
      copayLines: [{ sourceKey: 'lab:1', description: 'Lab copay', category: 'laboratory', quantity: 1, unitPrice: 10, total: 10 }],
      totalBillAmount: 100, patientCopayAmount: 10, insurerClaimAmount: 90,
      claimItems: [{ category: 'laboratory', description: 'Lab', grossAmount: 100, patientShare: 10, insurerShare: 90 }],
    });
    expect(result.invoice).toEqual({ invoiceId: 'ins-1', invoiceNumber: 'INV-I', total: 90 });
    expect(result.copayInvoice?.invoiceId).toBe('copay-1');
    expect(result.claim.id).toBe('claim-1');
    const calls = hc.rpcCalls.filter((call) => call.name === 'create_insurance_visit_billing');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.p_copay_lines).toEqual([expect.objectContaining({ source_key: 'lab:1' })]);
  });

  it('posts the bill to Ledgr Invoicing as a VAT-exempt draft and links the visit', async () => {
    createInvoiceWithLines.mockClear();
    hc.handlers.set('patient_visits', (operation) => {
      if (operation === 'select') return { data: visitRow(), error: null };
      return { data: null, error: null };
    });
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));
    hc.invoiceRpcResult = { data: { invoice: { id: 'invoice-1', invoice_number: 'INV-0042', total_amount: 15_000 } }, error: null }

    const created = await createInvoiceForVisit({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      contactId: 'contact-1',
      currency: 'MWK',
      createdBy: 'user-1',
    });

    expect(reserveInvoiceNumber).toHaveBeenCalledWith(BUSINESS_ID);
    expect(created).toEqual({ invoiceId: 'invoice-1', invoiceNumber: 'INV-0042', total: 15_000 });
    const rpc = hc.rpcCalls.find((call) => call.name === 'create_visit_invoice');
    expect(rpc).toBeDefined();
    expect(rpc?.args.p_lines).toEqual([expect.objectContaining({
      source_key: `consultation:${VISIT_ID}`, billing_category: 'consultation',
      tax_code: 'vat_exempt', tax_amount: 0, line_total: 15_000,
    })]);
    expect(rpc?.args.p_commission_items).toEqual([expect.objectContaining({
      source_key: `consultation:${VISIT_ID}`, category: 'consultation', amount: 15_000,
    })]);
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'update')).toBe(false);
  });

  it('propagates cost-centre department_id from invoiceLines onto invoice_lines and omits header department when split across units', async () => {
    createInvoiceWithLines.mockClear();
    hc.handlers.set('patient_visits', (operation) => {
      if (operation === 'select') return { data: visitRow(), error: null };
      return { data: null, error: null };
    });
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));
    hc.invoiceRpcResult = { data: { invoice: { id: 'invoice-2', invoice_number: 'INV-0043', total_amount: 65_000 } }, error: null }

    await createInvoiceForVisit({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      contactId: 'contact-1',
      currency: 'MWK',
      invoiceLines: [
        {
          description: 'Medical Consultation & Clinical Assessment',
          category: 'consultation',
          quantity: 1,
          unitPrice: 15_000,
          total: 15_000,
          departmentId: 'dept-opd',
        },
        {
          description: 'Bed stay: Labour Ward - Bed 1 (1 night)',
          category: 'accommodation',
          quantity: 1,
          unitPrice: 50_000,
          total: 50_000,
          departmentId: 'dept-labour-ward',
        },
      ],
    });

    const rpc = hc.rpcCalls.find((call) => call.name === 'create_visit_invoice');
    expect(rpc?.args.p_invoice).toMatchObject({ department_id: null });
    expect(rpc?.args.p_lines).toEqual([
      expect.objectContaining({ description: 'Medical Consultation & Clinical Assessment', department_id: 'dept-opd', source_key: `consultation:${VISIT_ID}` }),
      expect.objectContaining({ description: 'Bed stay: Labour Ward - Bed 1 (1 night)', department_id: 'dept-labour-ward', source_key: expect.stringContaining('admission_bed:') }),
    ]);
  });

  it('surfaces active duplicate visit invoices from the atomic RPC (DEF-04b)', async () => {
    createInvoiceWithLines.mockClear();
    hc.invoiceRpcResult = { data: null, error: new Error('An active invoice has already been generated for this visit.') };
    hc.handlers.set('patient_visits', () => ({
      data: visitRow({ invoice_id: 'existing-inv-1', copay_invoice_id: 'existing-copay-1' }),
      error: null,
    }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));

    await expect(
      createInvoiceForVisit({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        contactId: 'contact-1',
        currency: 'MWK',
      }),
    ).rejects.toThrow(/already been generated/i);

    hc.invoiceRpcResult = { data: null, error: new Error('An active co-pay invoice has already been generated for this visit.') };
    await expect(
      createInvoiceForVisit({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        contactId: 'contact-1',
        currency: 'MWK',
        isCopay: true,
      }),
    ).rejects.toThrow(/co-pay invoice has already been generated/i);
    expect(createInvoiceWithLines).not.toHaveBeenCalled();
  });

  it('stamps the treating clinician on the visit so billing can accrue commission', async () => {
    const consultation = {
      id: 'consultation-1',
      business_id: BUSINESS_ID,
      visit_id: VISIT_ID,
      patient_id: PATIENT_ID,
      doctor_id: 'doctor-1',
      chief_complaint: 'Fever',
      diagnosis: 'Malaria',
    };
    hc.rpcOverrides.set('save_healthcare_consultation', {
      data: { consultation, visit: visitRow({ attending_doctor_id: 'doctor-1' }) }, error: null,
    });

    await saveConsultation({
      business_id: BUSINESS_ID,
      visit_id: VISIT_ID,
      patient_id: PATIENT_ID,
      doctor_id: 'doctor-1',
      chief_complaint: 'Fever',
      diagnosis: 'Malaria',
    });

    expect(hc.rpcCalls.find((call) => call.name === 'save_healthcare_consultation')?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_visit_id: VISIT_ID,
      p_patient_id: PATIENT_ID,
      p_doctor_id: 'doctor-1',
      p_status: 'draft',
    });
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'update')).toBe(false);
  });

  it('refuses to post an invoice without a payer contact', async () => {
    await expect(
      createInvoiceForVisit({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        contactId: '',
        currency: 'MWK',
      }),
    ).rejects.toThrow('Select the invoice customer or payer first');
  });
});

describe('clearing an emptied order', () => {
  it('deletes the pending prescription when every medication row is removed', async () => {

    await expect(
      saveVisitPrescription({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        patientId: PATIENT_ID,
        doctorId: 'doctor-1',
        items: [],
      }),
    ).resolves.toBeNull();

    expect(hc.rpcCalls.at(-1)).toMatchObject({ name: 'save_visit_prescription', args: { p_items: [] } });
  });

  it('keeps editable lab drafts ordered-only and returns all non-cancelled review states with items', async () => {
    const rows = [
      { id: 'order-1', status: 'ordered', items: [{ id: 'item-1', test_name: 'Test A' }] },
      { id: 'order-2', status: 'sample_collected', items: [{ id: 'item-2', test_name: 'Test B' }] },
      { id: 'order-3', status: 'completed', items: [{ id: 'item-3', test_name: 'Test C' }] },
      { id: 'order-4', status: 'cancelled', items: [{ id: 'item-4', test_name: 'Test D' }] },
    ];
    let queryCount = 0;
    hc.handlers.set('lab_orders', (operation) => {
      queryCount += 1;
      return {
        data:
          operation !== 'select'
            ? null
            : queryCount === 1
              ? rows.filter((row) => row.status === 'ordered')
              : rows.filter((row) => row.status !== 'cancelled'),
        error: null,
      };
    });

    const editable = await getVisitLabOrders(BUSINESS_ID, VISIT_ID);
    const draftCall = hc.calls.at(-1);
    expect(editable.map((order) => order.status)).toEqual(['ordered']);
    expect(draftCall?.filters).toContainEqual(['eq', ['status', 'ordered']]);

    const review = await getVisitLabResults(BUSINESS_ID, VISIT_ID);
    const reviewCall = hc.calls.at(-1);
    expect(review.map((order) => order.status)).toEqual(['ordered', 'sample_collected', 'completed']);
    expect(review.every((order) => (order.items ?? []).length === 1)).toBe(true);
    expect(reviewCall?.filters).toContainEqual(['neq', ['status', 'cancelled']]);
    expect(reviewCall?.filters.find(([method]) => method === 'select')?.[1][0]).toBe(
      '*, items:lab_order_items(*)',
    );
  });

  it('surfaces a diagnostic lab query failure to its caller', async () => {
    const failure = new Error('query unavailable');
    hc.handlers.set('lab_orders', () => ({ data: null, error: failure }));
    await expect(getVisitLabResults(BUSINESS_ID, VISIT_ID)).rejects.toBe(failure);
  });

  it('stamps the tenant on every laboratory item it creates', async () => {
    hc.handlers.set('lab_orders', (operation) =>
      operation === 'insert'
        ? { data: { id: 'lab-1' }, error: null }
        : { data: null, error: null },
    );
    hc.handlers.set('lab_order_items', () => ({ error: null }));

    await saveVisitLabOrder({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      patientId: PATIENT_ID,
      doctorId: 'doctor-1',
      items: [{ test_name: 'Random Blood Sugar', unit_price: 5000 }],
    });

    expect(hc.rpcCalls.at(-1)).toMatchObject({ name: 'save_visit_lab_order', args: {
      p_business_id: BUSINESS_ID, p_items: [expect.objectContaining({ test_name: 'Random Blood Sugar' })],
    } });
  });

  it('deletes the open lab order when every test is removed', async () => {
    await expect(
      saveVisitLabOrder({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        patientId: PATIENT_ID,
        doctorId: 'doctor-1',
        items: [],
      }),
    ).resolves.toBeNull();

    expect(hc.rpcCalls.at(-1)).toMatchObject({ name: 'save_visit_lab_order', args: { p_items: [] } });
  });
});

describe('allergy safety warnings', () => {
  it('flags a direct allergy match on a prescribed medication', () => {
    const warnings = findAllergyWarnings(['Aspirin'], ['Aspirin 300mg']);
    expect(warnings).toEqual([
      { allergen: 'aspirin', medication: 'Aspirin 300mg', severity: 'high' },
    ]);
  });

  it('flags cross-reactivity inside a known drug class', () => {
    const warnings = findAllergyWarnings(['Penicillin'], ['Amoxicillin 500mg']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ allergen: 'penicillin', severity: 'high' });
    expect(describeAllergyWarnings(warnings)).toContain('Amoxicillin 500mg');
    expect(describeAllergyWarnings(warnings)).toContain('penicillin');
  });

  it('does not warn on an unrelated medication or an empty chart', () => {
    expect(findAllergyWarnings(['Penicillin'], ['Paracetamol 500mg'])).toEqual([]);
    expect(findAllergyWarnings([], ['Amoxicillin'])).toEqual([]);
    expect(findAllergyWarnings(['Penicillin'], [])).toEqual([]);
    expect(findAllergyWarnings(null, null)).toEqual([]);
    expect(describeAllergyWarnings([])).toBe('');
  });

  it('matches case-insensitively and ignores very short allergen tokens', () => {
    expect(findAllergyWarnings(['penicillin'], ['AMOXICILLIN'])).toHaveLength(1);
    expect(findAllergyWarnings(['ab'], ['Abciximab'])).toEqual([]);
  });
});

describe('vital sign red flags & clinical safety helpers', () => {
  it('flags critical hypoxia, severe hypertension, high fever, and suggests emergency acuity', async () => {
    const { evaluateVitalRedFlags } = await import('../healthcareService');
    const result = evaluateVitalRedFlags({
      oxygen_saturation: 86,
      systolic_bp: 195,
      diastolic_bp: 115,
      temperature: 39.8,
      heart_rate: 132,
      respiratory_rate: 28,
    });
    expect(result.suggestedAcuity).toBe('emergency');
    expect(result.flags.length).toBeGreaterThanOrEqual(4);
    expect(result.flags.some((f) => f.severity === 'critical')).toBe(true);
  });

  it('returns routine acuity and zero flags for normal vitals', async () => {
    const { evaluateVitalRedFlags } = await import('../healthcareService');
    const result = evaluateVitalRedFlags({
      oxygen_saturation: 98,
      systolic_bp: 118,
      diastolic_bp: 76,
      temperature: 36.8,
      heart_rate: 74,
      respiratory_rate: 16,
    });
    expect(result.suggestedAcuity).toBe('routine');
    expect(result.flags).toEqual([]);
  });

  it('detects clinically significant drug-drug interactions', async () => {
    const { findDrugInteractions } = await import('../healthcareService');
    const interactions = findDrugInteractions(['Warfarin 5mg', 'Ibuprofen 400mg']);
    expect(interactions.length).toBeGreaterThanOrEqual(1);
    expect(interactions[0].severity).toBe('major');
    expect(findDrugInteractions(['Paracetamol 500mg', 'Amoxicillin 500mg'])).toEqual([]);
  });

  it('resolves consultation tariff from catalogue service or falls back to default', async () => {
    const { resolveConsultationTariff } = await import('../healthcareService');
    hc.handlers.set('products', () => ({ data: [], error: null }));
    const fallbackRes = await resolveConsultationTariff(BUSINESS_ID, 'in_person');
    expect(fallbackRes.fee).toBe(15_000);

    hc.handlers.set('products', () => ({
      data: [
        {
          id: 'svc-1',
          name: 'General Outpatient Consultation',
          sale_price: 22_500,
          unit_price: 22_500,
          healthcare_item_type: 'service',
          is_active: true,
          department_id: 'dept-opd',
        },
      ],
      error: null,
    }));
    const catalogueRes = await resolveConsultationTariff(BUSINESS_ID, 'in_person');
    expect(catalogueRes.fee).toBe(22_500);
    expect(catalogueRes.departmentId).toBe('dept-opd');
  });
});

describe('finalizeAndPayVisitInvoice idempotency key (DEF-01)', () => {
  beforeEach(() => {
    recordInvoicePayment.mockClear();
    hc.rpcOverrides.set('finalize_and_pay_visit_invoice', {
      data: null,
      error: { code: '42883', message: 'function public.finalize_and_pay_visit_invoice does not exist' },
    });
    hc.rpcOverrides.set('finalize_visit_invoice', {
      data: { invoice: { id: '44444444-4444-4444-8444-444444444444', business_id: BUSINESS_ID, visit_id: VISIT_ID, status: 'sent' } },
      error: null,
    });
  });

  it('passes a valid UUID clientKey and mints distinct UUIDs for equal-amount split payments', async () => {
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    hc.handlers.set('invoices', () => ({
      data: {
        id: '44444444-4444-4444-8444-444444444444',
        business_id: BUSINESS_ID,
        invoice_number: 'INV-0042',
        status: 'sent',
        total_amount: 130,
        amount_paid: 0,
        amount_due: 130,
        department_id: null,
      },
      error: null,
    }));

    await finalizeAndPayVisitInvoice({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      invoiceId: '44444444-4444-4444-8444-444444444444',
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-03',
    });
    await finalizeAndPayVisitInvoice({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      invoiceId: '44444444-4444-4444-8444-444444444444',
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-03',
    });

    expect(recordInvoicePayment).toHaveBeenCalledTimes(2);
    const key1 = recordInvoicePayment.mock.calls[0]?.[1];
    const key2 = recordInvoicePayment.mock.calls[1]?.[1];
    expect(String(key1)).toMatch(UUID_RE);
    expect(String(key2)).toMatch(UUID_RE);
    expect(key1).not.toBe(key2);
  });

  it('preserves an explicit UUID clientKey across double-submit retries', async () => {
    hc.handlers.set('invoices', () => ({
      data: {
        id: '44444444-4444-4444-8444-444444444444',
        business_id: BUSINESS_ID,
        invoice_number: 'INV-0042',
        status: 'sent',
        total_amount: 130,
        amount_paid: 0,
        amount_due: 130,
        department_id: null,
      },
      error: null,
    }));
    const retryKey = '55555555-5555-4555-8555-555555555555';

    await finalizeAndPayVisitInvoice({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      invoiceId: '44444444-4444-4444-8444-444444444444',
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-03',
      clientKey: retryKey,
    });

    expect(recordInvoicePayment.mock.calls[0]?.[1]).toBe(retryKey);
  });
});

describe('WP-07 prescription safety override enforcement', () => {
  it('blocks saveVisitPrescription on allergy or drug interaction conflicts without explicit confirmation and reason', async () => {
    await expect(
      saveVisitPrescription({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        patientId: PATIENT_ID,
        doctorId: 'doctor-1',
        patientAllergies: ['Penicillin'],
        items: [
          {
            medication_name: 'Amoxicillin 500mg',
            dosage: '500mg',
            frequency: 'TDS',
            duration_days: 5,
            quantity: 15,
            unit_price: 200,
          },
        ],
      }),
    ).rejects.toThrow(/allergy conflict/i);

    await expect(
      saveVisitPrescription({
        businessId: BUSINESS_ID,
        visitId: VISIT_ID,
        patientId: PATIENT_ID,
        doctorId: 'doctor-1',
        patientAllergies: [],
        items: [
          {
            medication_name: 'Warfarin 5mg',
            dosage: '5mg',
            frequency: 'OD',
            duration_days: 7,
            quantity: 7,
            unit_price: 100,
          },
          {
            medication_name: 'Ibuprofen 400mg',
            dosage: '400mg',
            frequency: 'TDS',
            duration_days: 5,
            quantity: 15,
            unit_price: 50,
          },
        ],
      }),
    ).rejects.toThrow(/drug interaction/i);

    expect(hc.calls.some((call) => call.table === 'prescriptions' && call.operation === 'insert')).toBe(false);
  });

  it('persists safety override summary onto prescriptions.notes when confirmed with a reason', async () => {
    hc.handlers.set('prescriptions', (operation) => {
      if (operation === 'select') return { data: null, error: null };
      return { data: { id: 'rx-1', items: [] }, error: null };
    });
    hc.handlers.set('prescription_items', () => ({ error: null }));

    await saveVisitPrescription({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      patientId: PATIENT_ID,
      doctorId: 'doctor-1',
      patientAllergies: ['Penicillin'],
      allergyConfirmed: true,
      overrideReason: 'Mild past rash; patient monitored in clinic',
      items: [
        {
          medication_name: 'Amoxicillin 500mg',
          dosage: '500mg',
          frequency: 'TDS',
          duration_days: 5,
          quantity: 15,
          unit_price: 200,
        },
      ],
    });

    const rpc = hc.rpcCalls.find((call) => call.name === 'save_visit_prescription');
    expect(rpc?.args.p_notes).toContain('[Safety Override Confirmed]');
    expect(rpc?.args.p_notes).toContain('Mild past rash');
    expect(rpc?.args.p_safety_override_reason).toBe('Mild past rash; patient monitored in clinic');
  });
});

describe('WP-14 patient update & appointment reschedule/check-in guards', () => {
  it('updates patient demographic & clinical fields through the authorized command without altering MRN', async () => {
    hc.rpcOverrides.set('save_healthcare_patient', {
      data: { ...BASE_PATIENT, phone: '+265991234567', allergies: ['Penicillin', 'Sulfa'] }, error: null,
    });

    const updated = await updatePatient(BUSINESS_ID, PATIENT_ID, {
      first_name: 'Jane',
      last_name: 'Banda',
      phone: '+265991234567',
      allergies: ['Penicillin', 'Sulfa'],
    });

    const patientRpc = hc.rpcCalls.find((call) => call.name === 'save_healthcare_patient');
    expect(patientRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_patient_id: PATIENT_ID,
      p_branch_id: null,
      p_patient: { first_name: 'Jane', last_name: 'Banda', phone: '+265991234567', allergies: ['Penicillin', 'Sulfa'] },
    });
    expect((patientRpc?.args.p_patient as Record<string, unknown>).mrn).toBeUndefined();
    expect(updated.phone).toBe('+265991234567');
  });

  it('reschedules an active appointment back to scheduled with updated date/time', async () => {
    hc.handlers.set('healthcare_appointments', (op) => {
      if (op === 'select') return { data: { status: 'confirmed' }, error: null };
      return {
        data: {
          id: 'appt-1',
          business_id: BUSINESS_ID,
          patient_id: PATIENT_ID,
          appointment_date: '2026-12-15',
          start_time: '10:30',
          status: 'scheduled',
        },
        error: null,
      };
    });

    const updated = await rescheduleHealthcareAppointment({
      businessId: BUSINESS_ID,
      appointmentId: 'appt-1',
      appointmentDate: '2026-12-15',
      startTime: '10:30',
    });

    expect(updated.status).toBe('scheduled');
    expect(updated.appointment_date).toBe('2026-12-15');
  });

  it('rejects rescheduling a cancelled or checked-in appointment', async () => {
    hc.handlers.set('healthcare_appointments', () => ({
      data: null,
      error: null,
    }));

    await expect(
      rescheduleHealthcareAppointment({
        businessId: BUSINESS_ID,
        appointmentId: 'appt-1',
        appointmentDate: '2026-12-15',
        startTime: '10:30',
      }),
    ).rejects.toThrow(/can be rescheduled/i);
  });

  it('uses the atomic check-in RPC and returns its linked visit', async () => {
    hc.rpcResult = { data: visitRow({ id: VISIT_ID, attending_doctor_id: 'doctor-1' }), error: null };
    const visit = await checkInAppointment({
      id: 'appt-1',
      business_id: BUSINESS_ID,
      patient_id: PATIENT_ID,
      doctor_id: 'doctor-1',
      appointment_date: '2026-12-03',
      start_time: '09:00',
      end_time: null,
      visit_type: 'outpatient',
      reason: 'Cough',
      status: 'scheduled',
      reminder_channel: 'none',
      reminder_sent_at: null,
      visit_id: null,
      notes: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    });
    expect(visit.id).toBe(VISIT_ID);
    expect(hc.rpcCalls.at(-1)).toMatchObject({
      name: 'check_in_appointment',
      args: { p_business_id: BUSINESS_ID, p_appointment_id: 'appt-1' },
    });
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'insert')).toBe(false);
  });

  it('rejects checking in a cancelled appointment', async () => {
    await expect(
      checkInAppointment({
        id: 'appt-cancelled',
        business_id: BUSINESS_ID,
        patient_id: PATIENT_ID,
        doctor_id: null,
        appointment_date: '2026-12-03',
        start_time: '09:00',
        end_time: null,
        visit_type: 'outpatient',
        reason: null,
        status: 'cancelled',
        reminder_channel: 'none',
        reminder_sent_at: null,
        visit_id: null,
        notes: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      }),
    ).rejects.toThrow(/Cannot check in an appointment with status "cancelled"/i);
  });
});

describe('WP-12 (DEF-09): dispensed-quantity pharmacy billing & consultation-fee gating', () => {
  it('excludes un-dispensed prescriptions and bills only quantity_dispensed (including fractional quantities)', () => {
    const items = buildBillItems({
      consultationFee: 0,
      prescriptionItems: [
        { medication_name: 'Amoxicillin 500mg', dosage: '500mg', quantity: 20, quantity_dispensed: 0, unit_price: 500 },
        { medication_name: 'Ibuprofen 400mg', dosage: '400mg', quantity: 10, unit_price: 200 },
        { medication_name: 'Paracetamol Syrup', dosage: '120mg/5ml', quantity: 5, quantity_dispensed: 2.5, unit_price: 100 },
      ],
    });

    expect(items).toHaveLength(1);
    expect(items.some((i) => i.category === 'consultation')).toBe(false);
    expect(items[0]).toMatchObject({
      category: 'pharmacy',
      quantity: 2.5,
      unitPrice: 100,
      total: 250,
    });
  });

  it('honours an explicit zero consultation tariff from catalogue without falling back to CONSULTATION_FEE', async () => {
    const { resolveConsultationTariff } = await import('../healthcareService');
    hc.handlers.set('products', () => ({
      data: [
        {
          id: 'svc-followup-free',
          name: 'Follow-Up Review',
          sale_price: 0,
          unit_price: 0,
          healthcare_item_type: 'service',
          is_active: true,
          department_id: 'dept-opd',
        },
      ],
      error: null,
    }));

    const tariff = await resolveConsultationTariff(BUSINESS_ID, 'follow_up');
    expect(tariff.fee).toBe(0);
    expect(tariff.label).toBe('Follow-Up Review');
  });

  it('omits consultation line in getPatientVisitBill when gated off (consultationFee: 0, includeConsultation: false, or pharmacy_only)', async () => {
    hc.handlers.set('patient_visits', () => ({
      data: visitRow({ visit_type: 'pharmacy_only' }),
      error: null,
    }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({
      data: [
        {
          id: 'rx-1',
          status: 'partially_dispensed',
          items: [
            { id: 'rxi-1', medication_name: 'Amoxicillin', quantity: 10, quantity_dispensed: 0, unit_price: 500 },
            { id: 'rxi-2', medication_name: 'Paracetamol', quantity: 10, quantity_dispensed: 4, unit_price: 100 },
          ],
        },
      ],
      error: null,
    }));

    const pharmacyOnlyBill = await getPatientVisitBill(VISIT_ID);
    expect(pharmacyOnlyBill.items).toHaveLength(1);
    expect(pharmacyOnlyBill.items[0].category).toBe('pharmacy');
    expect(pharmacyOnlyBill.total).toBe(400);

    hc.handlers.set('patient_visits', () => ({ data: visitRow({ visit_type: 'outpatient' }), error: null }));
    const explicitlyGated = await getPatientVisitBill(VISIT_ID, { includeConsultation: false });
    expect(explicitlyGated.items.some((i) => i.category === 'consultation')).toBe(false);
    expect(explicitlyGated.total).toBe(400);

    const zeroFeeGated = await getPatientVisitBill(VISIT_ID, { consultationFee: 0 });
    expect(zeroFeeGated.items.some((i) => i.category === 'consultation')).toBe(false);
    expect(zeroFeeGated.total).toBe(400);
  });

  it('WP-15 (DEF-03): propagates visit branch_id into createInvoiceForVisit', async () => {
    const BRANCH_ID = '99999999-9999-4999-8999-999999999999';
    createInvoiceWithLines.mockClear();
    hc.handlers.set('patient_visits', () => ({
      data: visitRow({ branch_id: BRANCH_ID, visit_type: 'outpatient' }),
      error: null,
    }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('prescriptions', () => ({ data: [], error: null }));
    hc.handlers.set('products', () => ({ data: [], error: null }));
    hc.handlers.set('departments', () => ({ data: [], error: null }));
    hc.invoiceRpcResult = { data: { invoice: { id: 'invoice-branch-1', invoice_number: 'INV-0099', total_amount: 15_000 } }, error: null }

    const created = await createInvoiceForVisit({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      contactId: 'contact-1',
      currency: 'MWK',
    });

    expect(created.invoiceId).toBe('invoice-branch-1');
    const rpc = hc.rpcCalls.find((call) => call.name === 'create_visit_invoice');
    expect((rpc?.args.p_invoice as { branch_id?: string }).branch_id).toBe(BRANCH_ID);
  });
});

describe('WP-08b (DEF-10b): consultation signed-note lock & addendum workflow', () => {
  beforeEach(() => {
    hc.calls.length = 0;
    hc.handlers.clear();
  });

  it('refuses to overwrite a signed consultation note in place', async () => {
    hc.handlers.set('clinical_consultations', () => ({
      data: {
        id: 'consult-signed-1',
        status: 'signed',
        signed_at: '2026-12-03T10:00:00Z',
      },
      error: null,
    }));

    await expect(
      saveConsultation({
        id: 'consult-signed-1',
        business_id: BUSINESS_ID,
        visit_id: VISIT_ID,
        patient_id: PATIENT_ID,
        doctor_id: 'doctor-1',
        chief_complaint: 'Edited complaint',
        diagnosis: 'Edited diagnosis',
      }),
    ).rejects.toThrow(/locked and immutable/i);

    const updates = hc.calls.filter(
      (c) => c.table === 'clinical_consultations' && c.operation === 'update',
    );
    expect(updates).toHaveLength(0);
  });

  it('signs a draft consultation and prevents re-signing', async () => {
    hc.handlers.set('clinical_consultations', (operation) => {
      if (operation === 'select') {
        return {
          data: {
            id: 'consult-draft-1',
            status: 'draft',
            signed_at: null,
            doctor_id: 'doctor-1',
          },
          error: null,
        };
      }
      return {
        data: {
          id: 'consult-draft-1',
          status: 'signed',
          signed_at: '2026-12-03T11:00:00Z',
          signed_by: 'doctor-1',
        },
        error: null,
      };
    });

    hc.rpcOverrides.set('sign_clinical_consultation', {
      data: {
        id: 'consult-draft-1', business_id: BUSINESS_ID, status: 'signed',
        signed_at: '2026-12-03T11:00:00Z', signed_by: 'doctor-1',
      },
      error: null,
    });
    const signed = await signConsultation(BUSINESS_ID, 'consult-draft-1', 'doctor-1');
    expect(signed.status).toBe('signed');
    expect(signed.signed_at).toBeTruthy();

    hc.handlers.set('clinical_consultations', () => ({
      data: {
        id: 'consult-draft-1',
        status: 'signed',
        signed_at: '2026-12-03T11:00:00Z',
        doctor_id: 'doctor-1',
      },
      error: null,
    }));

    await expect(signConsultation(BUSINESS_ID, 'consult-draft-1', 'doctor-1')).rejects.toThrow(
      /already signed and locked/i,
    );
  });

  it('rejects addenda on unsigned drafts and appends immutable addenda on signed notes', async () => {
    hc.handlers.set('clinical_consultations', () => ({
      data: { id: 'consult-draft-1', status: 'draft', signed_at: null, branch_id: null },
      error: null,
    }));

    await expect(
      addConsultationAddendum({
        businessId: BUSINESS_ID,
        consultationId: 'consult-draft-1',
        visitId: VISIT_ID,
        patientId: PATIENT_ID,
        authorId: 'doctor-1',
        addendumText: 'Correction before signing',
      }),
    ).rejects.toThrow(/signed and locked/i);

    hc.handlers.set('clinical_consultations', () => ({
      data: {
        id: 'consult-signed-1',
        status: 'signed',
        signed_at: '2026-12-03T11:00:00Z',
        branch_id: 'branch-1',
      },
      error: null,
    }));
    hc.handlers.set('clinical_consultation_addenda', () => ({
      data: {
        id: 'addendum-1',
        business_id: BUSINESS_ID,
        branch_id: 'branch-1',
        consultation_id: 'consult-signed-1',
        visit_id: VISIT_ID,
        patient_id: PATIENT_ID,
        author_id: 'doctor-1',
        reason: 'Lab follow-up',
        addendum_text: 'Culture returned negative.',
        created_at: '2026-12-03T12:00:00Z',
      },
      error: null,
    }));

    const addendum = await addConsultationAddendum({
      businessId: BUSINESS_ID,
      consultationId: 'consult-signed-1',
      visitId: VISIT_ID,
      patientId: PATIENT_ID,
      authorId: 'doctor-1',
      reason: 'Lab follow-up',
      addendumText: 'Culture returned negative.',
    });

    expect(addendum.id).toBe('addendum-1');
    expect(addendum.branch_id).toBe('branch-1');
    const insertCall = hc.calls.find(
      (c) => c.table === 'clinical_consultation_addenda' && c.operation === 'insert',
    );
    expect(insertCall?.values).toMatchObject({
      consultation_id: 'consult-signed-1',
      branch_id: 'branch-1',
      addendum_text: 'Culture returned negative.',
    });
  });
});

describe('WP-19a (DEF-19): configurable healthcare billing tax policy', () => {
  beforeEach(() => {
    hc.handlers.clear();
    hc.calls.length = 0;
    createInvoiceWithLines.mockReset();
    createInvoiceWithLines.mockResolvedValue({
      invoice: { id: 'inv-tax-1', invoice_number: 'INV-2026-0099' },
      lines: [],
    });
  });

  it('honours product_tax_codes + tax_configurations on getPatientVisitBill and createInvoiceForVisit', async () => {
    hc.handlers.set('patient_visits', () => ({
      data: {
        id: VISIT_ID,
        business_id: BUSINESS_ID,
        branch_id: null,
        visit_type: 'outpatient',
        visit_date: '2026-12-03',
        invoice_id: null,
        copay_invoice_id: null,
        attending_doctor_id: null,
        patient: {
          id: PATIENT_ID,
          first_name: 'Jane',
          last_name: 'Doe',
          mrn: 'PAT-2026-0001',
          billing_type: 'cash',
        },
      },
      error: null,
    }));
    hc.handlers.set('businesses', () => ({
      data: {
        vat_registered: true,
        healthcare_tax_mode: 'product_tax_codes',
        healthcare_taxable_categories: [],
      },
      error: null,
    }));
    hc.handlers.set('tax_configurations', () => ({
      data: [
        {
          id: 'tc-1',
          tax_code: 'vat_standard',
          name: 'Standard VAT',
          rate: 16,
          is_active: true,
          effective_from: '2026-01-01',
          effective_to: null,
          mra_reference: 'VAT Act',
        },
      ],
      error: null,
    }));
    hc.handlers.set('prescriptions', () => ({
      data: [
        {
          id: 'rx-1',
          items: [
            {
              id: 'rxi-1',
              product_id: 'prod-otc',
              medication_name: 'Digital Thermometer',
              dosage: null,
              quantity: 1,
              quantity_dispensed: 1,
              unit_price: 10_000,
            },
            {
              id: 'rxi-2',
              product_id: 'prod-rx',
              medication_name: 'Amoxicillin',
              dosage: '500mg',
              quantity: 10,
              quantity_dispensed: 10,
              unit_price: 200,
            },
          ],
        },
      ],
      error: null,
    }));
    hc.handlers.set('products', () => ({
      data: [
        { id: 'prod-otc', name: 'Digital Thermometer', sales_tax_code: 'vat_standard', department_id: null },
        { id: 'prod-rx', name: 'Amoxicillin', sales_tax_code: 'vat_exempt', department_id: null },
      ],
      error: null,
    }));
    hc.handlers.set('lab_orders', () => ({ data: [], error: null }));
    hc.handlers.set('radiology_orders', () => ({ data: [], error: null }));
    hc.handlers.set('clinical_procedure_orders', () => ({ data: [], error: null }));
    hc.handlers.set('hospital_admissions', () => ({ data: [], error: null }));
    hc.handlers.set('departments', () => ({ data: [], error: null }));

    const bill = await getPatientVisitBill(VISIT_ID, { consultationFee: 15_000 });
    expect(bill.subtotal).toBe(27_000);
    expect(bill.tax).toBe(1_600); // 16% on 10,000 OTC item only
    expect(bill.total).toBe(28_600);

    await createInvoiceForVisit({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      contactId: 'cust-1',
      currency: 'MWK',
      consultationFee: 15_000,
    });

    const rpc = hc.rpcCalls.find((call) => call.name === 'create_visit_invoice');
    const header = rpc?.args.p_invoice as Record<string, unknown>;
    const lines = rpc?.args.p_lines as Array<Record<string, unknown>>;
    expect(header.subtotal).toBe(27_000);
    expect(header.taxable_amount).toBe(10_000);
    expect(header.vat_amount).toBe(1_600);
    expect(header.total_amount).toBe(28_600);
    expect(header.amount_due).toBe(28_600);

    const otcLine = lines.find((l) => String(l.description).includes('Thermometer'));
    expect(otcLine).toMatchObject({
      tax_code: 'vat_standard',
      tax_rate: 0.16,
      tax_amount: 1_600,
      line_subtotal: 10_000,
      line_total: 11_600,
    });
  });
});



