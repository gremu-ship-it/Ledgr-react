/**
 * WP-10: Live PG verification for submitted insurance claim invoice tie-out
 * and atomic settlement syncing claim.invoice_id + balanced settlement GL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

describe('WP-10: Insurance claim tie-out & settlement sync to claim.invoice_id', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let ownerId: string;
  let billingClerkId: string;
  let bizId: string;
  let branchId: string;
  let contactId: string;
  let patientId: string;
  let visitId: string;
  let invoiceId: string;
  let providerId: string;
  let arAcctId: string;
  let bankAcctId: string;
  let writeOffAcctId: string;

  beforeAll(async () => {
    db = await createDatabaseFixture();
    ownerId = randomUUID();
    billingClerkId = randomUUID();
    for (const [id, name] of [
      [ownerId, 'WP10 Owner'],
      [billingClerkId, 'WP10 Billing'],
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
        "select public.create_business_with_owner('WP10 Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizId],
    );
    const accts = await db.client.query(
      "select id, code, account_type from public.accounts where business_id=$1 and is_active=true and is_group=false and deleted_at is null",
      [bizId],
    );
    arAcctId = accts.rows.find((a: any) => a.code === '1120')?.id ?? accts.rows.find((a: any) => a.account_type === 'asset')?.id;
    bankAcctId = accts.rows.find((a: any) => a.code === '1110')?.id ?? accts.rows.find((a: any) => a.account_type === 'asset' && a.id !== arAcctId)?.id;
    writeOffAcctId = accts.rows.find((a: any) => a.account_type === 'expense')?.id;

    branchId = (
      await db.client.query("insert into public.branches(business_id, name, code) values($1, 'Main', 'M1') returning id", [bizId])
    ).rows[0].id;
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, 'sales_clerk', 'billing_clerk', $3, true)",
      [bizId, billingClerkId, branchId],
    );
    contactId = (
      await db.client.query(
        "insert into public.contacts(business_id, name, contact_type, is_active, wht_exempt) values($1, 'MASM Insurer', 'customer', true, false) returning id",
        [bizId],
      )
    ).rows[0].id;
    patientId = (
      await db.client.query(
        "insert into public.patients(business_id, branch_id, mrn, first_name, last_name) values($1, $2, 'MRN-WP10-1', 'Kondwani', 'Mwale') returning id",
        [bizId, branchId],
      )
    ).rows[0].id;
    visitId = (
      await db.client.query(
        "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'VIS-WP10-1', 'outpatient', 'in_billing', current_date) returning id",
        [bizId, branchId, patientId],
      )
    ).rows[0].id;

    const day = new Date().toISOString().slice(0, 10);
    invoiceId = (
      await db.client.query(
        "insert into public.invoices(business_id, contact_id, branch_id, invoice_type, invoice_number, status, issue_date, due_date, currency, original_currency, exchange_rate, original_amount, functional_currency, functional_amount, subtotal, taxable_amount, discount_amount, discount_percent, vat_amount, wht_amount, total_amount, amount_paid, amount_due, created_by) values($1, $2, $3, 'sales', 'INV-WP10-80', 'sent', $4, $4, 'MWK', 'MWK', 1, 80, 'MWK', 80, 80, 80, 0, 0, 0, 0, 80, 0, 80, $5) returning id",
        [bizId, contactId, branchId, day, ownerId],
      )
    ).rows[0].id;
    await db.client.query('update public.patient_visits set invoice_id = $1 where id = $2', [invoiceId, visitId]);

    providerId = (
      await db.client.query(
        "insert into public.insurance_providers(business_id, name, payer_code, receivable_account_id, settlement_account_id, write_off_account_id, is_active) values($1, 'MASM', 'MASM', $2, $3, $4, true) returning id",
        [bizId, arAcctId, bankAcctId, writeOffAcctId],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  it('links submitted claims to visit invoice so submitted claims tie out (tied: true) and settles claim.invoice_id atomically', async () => {
    const claimId = await db.commitAsRole('authenticated', billingClerkId, async (c: any) => {
      return (
        await c.query(
          "insert into public.insurance_claims(business_id, visit_id, patient_id, provider_id, claim_number, total_bill_amount, patient_copay_amount, insurer_claim_amount, status) values($1, $2, $3, $4, 'CLM-WP10-0001', 100, 20, 80, 'submitted') returning id",
          [bizId, visitId, patientId, providerId],
        )
      ).rows[0].id;
    });

    const submittedWithInv = Number(
      (
        await db.client.query(
          "select count(*)::int as cnt from public.insurance_claims where business_id = $1 and status = 'submitted' and invoice_id is not null",
          [bizId],
        )
      ).rows[0].cnt,
    );
    expect(submittedWithInv).toBe(1);

    const settleRes = await db.commitAsRole('authenticated', billingClerkId, async (c: any) => {
      return (
        await c.query(
          'select public.settle_insurance_claim($1, $2, $3, $4, $5, $6, $7, $8) as res',
          [bizId, claimId, 75, 'EFT-WP10-01', 'Tariff cap', arAcctId, bankAcctId, writeOffAcctId],
        )
      ).rows[0].res;
    });

    expect(settleRes.status).toBe('settled');
    expect(settleRes.invoice_id).toBe(invoiceId);
    expect(settleRes.settlement_journal_entry_id).toBeTruthy();

    const invAfter = (
      await db.client.query('select status, total_amount, amount_paid, amount_due from public.invoices where id = $1', [invoiceId])
    ).rows[0];
    expect(invAfter.status).toBe('paid');
    expect(Number(invAfter.amount_paid)).toBe(80);
    expect(Number(invAfter.amount_due)).toBe(0);

    const jl = (
      await db.client.query(
        'select coalesce(sum(case when is_debit then amount_base else 0 end),0)::numeric(14,2) as dr, coalesce(sum(case when not is_debit then amount_base else 0 end),0)::numeric(14,2) as cr from public.journal_lines where journal_entry_id = $1',
        [settleRes.settlement_journal_entry_id],
      )
    ).rows[0];
    expect(Number(jl.dr)).toBe(80);
    expect(Number(jl.cr)).toBe(80);
  });
});
