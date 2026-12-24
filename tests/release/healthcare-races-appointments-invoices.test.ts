/**
 * WP-09 (+DEF-17): Live PG concurrency races 5a (overlapping scheduled
 * appointments per provider/slot) and 5c (concurrent primary invoice commands per visit).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

describe('WP-09 (+DEF-17): Concurrent appointment slot & visit invoice races', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let ownerId: string;
  let adminId: string;
  let doctorId: string;
  let bizId: string;
  let patientId: string;
  let contactId: string;
  let branchId: string;
  let visitId: string;

  beforeAll(async () => {
    db = await createDatabaseFixture();
    ownerId = randomUUID();
    adminId = randomUUID();
    doctorId = randomUUID();
    for (const [id, name] of [
      [ownerId, 'WP09 Owner'],
      [adminId, 'WP09 Admin'],
      [doctorId, 'WP09 Doctor'],
    ] as const) {
      await db.client.query(
        'insert into auth.users(id, email, raw_user_meta_data) values($1, $2, $3)',
        [id, `${name.toLowerCase().replace(/\s+/g, '-')}@example.invalid`, JSON.stringify({ full_name: name })],
      );
    }

    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerId],
    );
    bizId = (
      await db.client.query(
        "select public.create_business_with_owner('WP09 Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizId],
    );
    branchId = (
      await db.client.query("insert into public.branches(business_id, name, code, is_active) values($1, 'Main', 'M1', true) returning id", [bizId])
    ).rows[0].id;
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, 'admin', 'medical_director', null, true), ($1, $3, 'supervisor', 'clinician', $4, true)",
      [bizId, adminId, doctorId, branchId],
    );
    contactId = (
      await db.client.query(
        "insert into public.contacts(business_id, name, contact_type, is_active, wht_exempt) values($1, 'WP09 Patient', 'customer', true, false) returning id",
        [bizId],
      )
    ).rows[0].id;
    patientId = (
      await db.client.query(
        "insert into public.patients(business_id, branch_id, mrn, first_name, last_name, gender, date_of_birth, phone) values($1, $2, 'MRN-WP09-1', 'Tadala', 'Banda', 'female', '1993-04-12', '+265991000010') returning id",
        [bizId, branchId],
      )
    ).rows[0].id;
    visitId = (
      await db.client.query(
        "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date, attending_doctor_id) values($1, $2, $3, 'VIS-WP09-1', 'outpatient', 'in_billing', current_date, $4) returning id",
        [bizId, branchId, patientId, doctorId],
      )
    ).rows[0].id;
    await db.client.query(
      "insert into public.doctor_fee_contracts(business_id, doctor_id, contract_type, consultation_share_percent) values($1, $2, 'percentage', 20)",
      [bizId, doctorId],
    );
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  it('race 5a: two concurrent bookings for the same doctor and slot allow exactly one winner', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    const slotDay = new Date().toISOString().slice(0, 10);

    try {
      const [r1, r2] = await Promise.allSettled([
        c2.commitAsRole('authenticated', ownerId, async (c: any) => {
          return (
            await c.query(
              "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
              [bizId, patientId, doctorId, slotDay, ownerId],
            )
          ).rows[0].id;
        }),
        c3.commitAsRole('authenticated', adminId, async (c: any) => {
          return (
            await c.query(
              "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
              [bizId, patientId, doctorId, slotDay, adminId],
            )
          ).rows[0].id;
        }),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 'fulfilled');
      const losers = [r1, r2].filter((r) => r.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      // Overlapping partial interval (14:45-15:15) must also be rejected
      await expect(
        c2.commitAsRole('authenticated', ownerId, (c: any) =>
          c.query(
            "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:45', '15:15', 'scheduled', $5)",
            [bizId, patientId, doctorId, slotDay, ownerId],
          ),
        ),
      ).rejects.toThrow();

      // Cancelling the winning appointment frees the slot for rebooking
      const winnerId = (winners[0] as PromiseFulfilledResult<string>).value;
      await c2.commitAsRole('authenticated', ownerId, (c: any) =>
        c.query("update public.healthcare_appointments set status = 'cancelled' where id = $1", [winnerId]),
      );
      await expect(
        c2.commitAsRole('authenticated', ownerId, (c: any) =>
          c.query(
            "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
            [bizId, patientId, doctorId, slotDay, ownerId],
          ),
        ),
      ).resolves.toBeTruthy();
    } finally {
      await c2.close();
      await c3.close();
    }
  });

  it('race 5c: concurrent primary invoice commands for one visit converge on a single draft invoice', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    const day = new Date().toISOString().slice(0, 10);
    let arrivals = 0;
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve; });
    const startTogether = async () => {
      arrivals += 1;
      if (arrivals === 2) releaseStart();
      await startGate;
    };

    try {
      expect(c2.client).not.toBe(c3.client);
      const insertVisitInvoice = (clientWrap: any, uid: string, invNum: string, isCopay = false) =>
        clientWrap.commitAsRole('authenticated', uid, async (c: any) => {
          if (!isCopay) await startTogether();
          const header = {
            business_id: bizId,
            branch_id: branchId,
            contact_id: contactId,
            visit_id: visitId,
            is_copay: isCopay,
            invoice_number: invNum,
            invoice_type: 'invoice',
            status: 'draft',
            issue_date: day,
            due_date: day,
            currency: 'MWK',
            exchange_rate: 1,
            rate_is_stale: false,
            template: 'professional',
            subtotal: 50,
            discount_amount: 0,
            discount_percent: 0,
            taxable_amount: 0,
            vat_amount: 0,
            wht_amount: 0,
            total_amount: 50,
            amount_paid: 0,
            amount_due: 50,
          };
          const lines = [{
            line_number: 1,
            source_key: `${isCopay ? 'copay' : 'consultation'}:${visitId}`,
            billing_category: 'consultation',
            description: 'Outpatient consultation',
            quantity: 1,
            unit_price: 50,
            line_subtotal: 50,
            line_total: 50,
            discount_amount: 0,
            discount_percent: 0,
            tax_amount: 0,
            tax_rate: 0,
            tax_code: 'vat_exempt',
            department_id: null,
          }];
          const commissionItems = [{
            source_key: `consultation:${visitId}`,
            category: 'consultation',
            description: 'Outpatient consultation',
            amount: 50,
          }];
          return (await c.query(
            'select public.create_visit_invoice($1, $2, $3::jsonb, $4::jsonb, $5, $6::uuid, $7::jsonb) as result',
            [bizId, visitId, JSON.stringify(header), JSON.stringify(lines), isCopay, randomUUID(), JSON.stringify(commissionItems)],
          )).rows[0].result.invoice.id as string;
        });

      const [r1, r2] = await Promise.allSettled([
        insertVisitInvoice(c2, ownerId, 'INV-WP09-1'),
        insertVisitInvoice(c3, adminId, 'INV-WP09-2'),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 'fulfilled');
      expect(winners).toHaveLength(2);
      const invoiceIds = winners.map((result) => (result as PromiseFulfilledResult<string>).value);
      expect(new Set(invoiceIds).size).toBe(1);
      const primaryInvoices = Number((await db.client.query(
        "select count(*)::int as count from public.invoices where business_id=$1 and visit_id=$2 and is_copay=false and is_supplemental=false and deleted_at is null and status not in ('void','credit_note')",
        [bizId, visitId],
      )).rows[0].count);
      expect(primaryInvoices).toBe(1);

      const invoiceId = invoiceIds[0];
      const invoiceLineCount = Number((await db.client.query(
        'select count(*)::int as count from public.invoice_lines where business_id=$1 and invoice_id=$2',
        [bizId, invoiceId],
      )).rows[0].count);
      expect(invoiceLineCount).toBe(1);
      const billedRows = await db.client.query(
        'select invoice_id, source_key from public.healthcare_visit_billed_items where business_id=$1 and visit_id=$2 and is_copay=false',
        [bizId, visitId],
      );
      expect(billedRows.rows).toEqual([{ invoice_id: invoiceId, source_key: `consultation:${visitId}` }]);
      const visitInvoice = (await db.client.query(
        'select invoice_id from public.patient_visits where id=$1 and business_id=$2',
        [visitId, bizId],
      )).rows[0].invoice_id;
      expect(visitInvoice).toBe(invoiceId);
      const earnings = await db.client.query(
        'select invoice_id, doctor_id, earned_commission from public.doctor_fee_earnings where business_id=$1 and visit_id=$2',
        [bizId, visitId],
      );
      expect(earnings.rows).toHaveLength(1);
      expect(earnings.rows[0].invoice_id).toBe(invoiceId);
      expect(earnings.rows[0].doctor_id).toBe(doctorId);
      expect(Number(earnings.rows[0].earned_commission)).toBe(10);

      // A co-pay split invoice on the same visit is still allowed.
      await expect(insertVisitInvoice(c2, ownerId, 'INV-WP09-COPAY', true)).resolves.toBeTruthy();
    } finally {
      await c2.close();
      await c3.close();
    }
  });

  it('WP-05 (DEF-04a/04a-RPC/04b): create_visit_invoice + finalize_and_pay_visit_invoice roll back atomically on closed period or overpayment, and commit AR + payment + completed visit for billing_clerk', async () => {
    const clerkId = randomUUID();
    const receptionId = randomUUID();
    await db.client.query(
      'insert into auth.users(id, email, raw_user_meta_data) values($1, $2, $3), ($4, $5, $6)',
      [
        clerkId,
        'wp05-clerk@example.invalid',
        JSON.stringify({ full_name: 'WP05 Clerk' }),
        receptionId,
        'wp05-reception@example.invalid',
        JSON.stringify({ full_name: 'WP05 Reception' }),
      ],
    );
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, 'accountant', 'billing_clerk', $4, true), ($1, $3, 'cashier', 'reception', $4, true)",
      [bizId, clerkId, receptionId, branchId],
    );

    const deptOpd = (
      await db.client.query(
        "insert into public.departments(business_id, branch_id, name, code, is_active) values($1, $2, 'OPD', 'OPD-WP05', true) returning id",
        [bizId, branchId],
      )
    ).rows[0].id as string;
    const deptLab = (
      await db.client.query(
        "insert into public.departments(business_id, branch_id, name, code, is_active) values($1, $2, 'Lab', 'LAB-WP05', true) returning id",
        [bizId, branchId],
      )
    ).rows[0].id as string;

    const visitClosed = (
      await db.client.query(
        "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'VIS-WP05-CLOSED', 'outpatient', 'in_billing', '2025-01-15') returning id",
        [bizId, branchId, patientId],
      )
    ).rows[0].id as string;
    const visitOpen = (
      await db.client.query(
        "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'VIS-WP05-OPEN', 'outpatient', 'in_billing', current_date) returning id",
        [bizId, branchId, patientId],
      )
    ).rows[0].id as string;

    const periodId = (
      await db.client.query(
        "insert into public.accounting_periods(business_id, name, period_start, period_end, is_closed) values($1, 'Jan 2025', '2025-01-01', '2025-01-31', false) returning id",
        [bizId],
      )
    ).rows[0].id as string;

    const c2 = await db.createSecondClient();
    const createVisitInvoice = async (visitId: string, invoiceNumber: string, issueDate: string) => {
      const header = {
        business_id: bizId,
        branch_id: branchId,
        contact_id: contactId,
        visit_id: visitId,
        is_copay: false,
        invoice_number: invoiceNumber,
        invoice_type: 'invoice',
        status: 'draft',
        issue_date: issueDate,
        due_date: issueDate,
        currency: 'MWK',
        exchange_rate: 1,
        rate_is_stale: false,
        template: 'professional',
        subtotal: 65,
        discount_amount: 0,
        discount_percent: 0,
        taxable_amount: 0,
        vat_amount: 0,
        wht_amount: 0,
        total_amount: 65,
        amount_paid: 0,
        amount_due: 65,
        created_by: clerkId,
      };
      const lines = [
        {
          line_number: 1,
          source_key: `consultation:${visitId}`,
          billing_category: 'consultation',
          description: 'Consultation',
          quantity: 1,
          unit_price: 50,
          line_subtotal: 50,
          line_total: 50,
          discount_amount: 0,
          discount_percent: 0,
          tax_amount: 0,
          tax_rate: 0,
          tax_code: 'vat_exempt',
          department_id: deptOpd,
        },
        {
          line_number: 2,
          source_key: `laboratory:${visitId}`,
          billing_category: 'laboratory',
          description: 'Lab Panel',
          quantity: 1,
          unit_price: 15,
          line_subtotal: 15,
          line_total: 15,
          discount_amount: 0,
          discount_percent: 0,
          tax_amount: 0,
          tax_rate: 0,
          tax_code: 'vat_exempt',
          department_id: deptLab,
        },
      ];
      return c2.commitAsRole('authenticated', clerkId, async (c: any) =>
        (await c.query(
          'select public.create_visit_invoice($1, $2, $3::jsonb, $4::jsonb, false, $5::uuid, \'[]\'::jsonb) as result',
          [bizId, visitId, JSON.stringify(header), JSON.stringify(lines), randomUUID()],
        )).rows[0].result.invoice.id as string,
      );
    };
    try {
      // 1. Create a draft invoice dated 2025-01-15 via the authorized healthcare billing command, then close Jan 2025.
      const closedInvId = await createVisitInvoice(visitClosed, 'INV-WP05-CLOSED', '2025-01-15');

      await c2.commitAsRole('authenticated', ownerId, (c: any) =>
        c.query("select public.close_accounting_period($1, 'Month end close')", [periodId]),
      );

      // Closed period must fail closed and roll back everything.
      await expect(
        c2.commitAsRole('authenticated', clerkId, (c: any) =>
          c.query(
            'select public.finalize_and_pay_visit_invoice($1, $2, $3, $4::jsonb, $5::uuid, true)',
            [
              bizId,
              visitClosed,
              closedInvId,
              JSON.stringify({ amount: 65, currency: 'MWK', payment_date: '2025-01-15', payment_method: 'cash' }),
              randomUUID(),
            ],
          ),
        ),
      ).rejects.toThrow(/closed/i);

      const closedInvRow = (
        await db.client.query('select status, amount_paid, journal_entry_id from public.invoices where id = $1', [
          closedInvId,
        ])
      ).rows[0];
      expect(closedInvRow.status).toBe('draft');
      expect(Number(closedInvRow.amount_paid)).toBe(0);
      expect(closedInvRow.journal_entry_id).toBeNull();
      expect(
        (await db.client.query('select count(*)::int as cnt from public.invoice_payments where invoice_id = $1', [closedInvId])).rows[0].cnt,
      ).toBe(0);
      expect(
        (await db.client.query('select stage from public.patient_visits where id = $1', [visitClosed])).rows[0].stage,
      ).toBe('in_billing');

      // 2. Open-period invoice: overpayment rolls back finalization + AR GL too.
      const today = new Date().toISOString().slice(0, 10);
      const openInvId = await createVisitInvoice(visitOpen, 'INV-WP05-OPEN', today);

      // Non-billing role (reception) is denied (42501).
      await expect(
        c2.commitAsRole('authenticated', receptionId, (c: any) =>
          c.query(
            'select public.finalize_and_pay_visit_invoice($1, $2, $3, $4::jsonb, $5::uuid, true)',
            [
              bizId,
              visitOpen,
              openInvId,
              JSON.stringify({ amount: 65, currency: 'MWK', payment_date: today, payment_method: 'cash' }),
              randomUUID(),
            ],
          ),
        ),
      ).rejects.toThrow();

      // Overpayment aborts the whole tx; invoice remains 'draft' with 0 AR GL.
      await expect(
        c2.commitAsRole('authenticated', clerkId, (c: any) =>
          c.query(
            'select public.finalize_and_pay_visit_invoice($1, $2, $3, $4::jsonb, $5::uuid, true)',
            [
              bizId,
              visitOpen,
              openInvId,
              JSON.stringify({ amount: 500, currency: 'MWK', payment_date: today, payment_method: 'cash' }),
              randomUUID(),
            ],
          ),
        ),
      ).rejects.toThrow(/exceeds/i);

      expect(
        (await db.client.query('select status, journal_entry_id from public.invoices where id = $1', [openInvId])).rows[0],
      ).toEqual({ status: 'draft', journal_entry_id: null });

      // 3. Exact payment by billing_clerk commits AR GL (split by department), settlement GL, paid status & completed visit.
      const payKey = randomUUID();
      const settled = (
        await c2.commitAsRole('authenticated', clerkId, (c: any) =>
          c.query(
            'select public.finalize_and_pay_visit_invoice($1, $2, $3, $4::jsonb, $5::uuid, true) as res',
            [
              bizId,
              visitOpen,
              openInvId,
              JSON.stringify({ amount: 65, currency: 'MWK', payment_date: today, payment_method: 'cash' }),
              payKey,
            ],
          ),
        )
      ).rows[0].res;

      expect(settled.status).toBe('paid');
      expect(Number(settled.amount_paid)).toBe(65);
      expect(Number(settled.amount_due)).toBe(0);
      expect(settled.visit_completed).toBe(true);
      expect(settled.ar_journal_entry_id).toBeTruthy();
      expect(settled.payment_journal_entry_id).toBeTruthy();

      const arLines = (
        await db.client.query(
          'select is_debit, amount_base, department_id from public.journal_lines where journal_entry_id = $1 order by line_number',
          [settled.ar_journal_entry_id],
        )
      ).rows;
      expect(arLines.some((l: any) => l.is_debit === false && l.department_id === deptOpd && Number(l.amount_base) === 50)).toBe(true);
      expect(arLines.some((l: any) => l.is_debit === false && l.department_id === deptLab && Number(l.amount_base) === 15)).toBe(true);

      expect(
        (await db.client.query('select stage from public.patient_visits where id = $1', [visitOpen])).rows[0].stage,
      ).toBe('completed');
    } finally {
      await c2.close();
    }
  });
});
