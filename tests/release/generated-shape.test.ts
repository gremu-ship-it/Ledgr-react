/**
 * The shape the other suites cannot reach: `invoices.amount_due` as a real
 * GENERATED ALWAYS column, as production has it.
 *
 * WHAT WENT WRONG WITHOUT THIS
 *
 * Production defines the column as
 *   GENERATED ALWAYS AS (total_amount - amount_paid) STORED
 * The repository builds it as a plain numeric kept in step by the Phase 10
 * trigger, so a shape comparison between the two finds nothing to model — the
 * values agree on every legitimate write. The shapes differ only on an
 * ILLEGITIMATE write: assigning the column is 428C9 on production and silently
 * accepted in every local suite.
 *
 * Two commands did assign it — `reverse_invoice_payment` and
 * `settle_insurance_claim` — so both would have failed on production at their
 * final invoice UPDATE, after the mirror journal and the trusted link had been
 * written. Neither path has ever completed on production, so nothing caught it:
 * zero reversed payment rows, and no settled claim has re-synced an invoice.
 *
 * This suite closes that hole by rebuilding the column as generated on this
 * fixture's own database (see tests/support/generated-shape.mjs: three dependent
 * views are dropped and recreated inside the fixture, nothing else), then
 * driving the four writers end to end:
 *
 *   record_invoice_payment -> reverse_invoice_payment
 *   void_invoice
 *   settle_insurance_claim
 *
 * The assertion that matters is not "no exception" — it is that `amount_due`
 * carries the right value *afterwards*, computed by the generation expression
 * rather than by the command.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { evidenceSuite } from './evidence';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { makeAmountDueGenerated, assignmentSqlState } from '../support/generated-shape.mjs';

describe('production generated shape: amount_due is GENERATED ALWAYS', () => {
  const test = evidenceSuite('generated-shape');
  const LAYER = 'real disposable PostgreSQL17 full migration replay; invoices.amount_due rebuilt as GENERATED ALWAYS; synthetic documents; authenticated command calls';
  const meta = (id: string, expected: string) => ({ id, expected, source: 'tests/release/generated-shape.test.ts', remediation: 'R13', layer: LAYER });

  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let biz: string;
  let owner: string;
  let contact: string;

  const one = async (sql: string, values: unknown[] = []) => (await db.client.query(sql, values)).rows[0];

  // The command path, exactly as the command suites exercise it: the function is
  // SECURITY DEFINER and owned by the migration role, so it is invoked there
  // with the caller's identity in the JWT claims — which is what auth.uid()
  // reads. Setup statements use `one` (no claims needed).
  const asOwner = async (sql: string, values: unknown[] = []) => {
    await db.client.query('begin');
    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)",
      [owner]);
    try {
      const r = await db.client.query(sql, values);
      await db.client.query('commit');
      return r.rows[0];
    } catch (e) {
      await db.client.query('rollback');
      throw e;
    }
  };

  beforeAll(async () => {
    db = await createDatabaseFixture();

    owner = randomUUID();
    await db.client.query('insert into auth.users(id, email) values($1, $2)', [owner, 'owner@example.invalid']);

    biz = (await one(
      `insert into public.businesses
         (name, base_currency, coa_template, expense_next_number, invoice_next_number,
          payroll_next_number, financial_year_start, timezone, vat_registered)
       values ('Gen Shape Ltd','MWK','mw','1','1','1','01-01','Africa/Blantyre',true) returning id`)).id;
    await db.client.query(
      `insert into public.business_users (business_id, user_id, role, is_active) values ($1,$2,'owner',true)`, [biz, owner]);
    contact = (await one(
      `insert into public.contacts(business_id, name, contact_type, is_active, wht_exempt)
       values($1, 'Customer', 'customer', true, false) returning id`, [biz])).id;

    // The chart of accounts the commands resolve by code: 1131 AR, 4112 income,
    // 2121 VAT payable, 1110 cash.
    const acct = async (code: string, name: string, type: string, normal: string) => one(
      `insert into public.accounts
         (business_id, code, name, account_type, currency, normal_balance,
          is_bank_account, is_group, is_system, opening_balance, is_active)
       values($1,$2,$3,$4,'MWK',$5,false,false,false,0,true) returning id`, [biz, code, name, type, normal]);
    await acct('1131', 'Accounts Receivable', 'asset', 'debit');
    await acct('1110', 'Cash', 'asset', 'debit');
    await acct('4112', 'Sales Income', 'income', 'credit');
    await acct('2121', 'VAT Payable', 'liability', 'credit');

    // The transformation under test. Everything above ran on the repository
    // shape; everything below runs on production's.
  }, 420_000);

  afterAll(async () => { await db?.cleanup(); });

  const rebuild = async () => {
    const report = await makeAmountDueGenerated(db.client);
    return report;
  };

  test(meta('GENERATED-SHAPE.REBUILD',
    'amount_due is GENERATED ALWAYS and assigning it raises 428C9, as on production'), async () => {
    const report = await rebuild();
    expect(report.shape.is_generated).toBe('ALWAYS');
    expect(report.shape.generation_expression).toBe('(total_amount - amount_paid)');
    expect(report.viewsRebuilt).toContain('public.v_ar_ageing');
    // The exact failure production produces, from the exact statement shape the
    // two commands used.
    expect(await assignmentSqlState(db.client)).toBe('428C9');
  });

  test(meta('GENERATED-SHAPE.REVERSE-PAYMENT',
    'record_invoice_payment then reverse_invoice_payment leave amount_due generated and correct'), async () => {
    const inv = await one(
      `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
                                   issue_date, due_date, currency, exchange_rate, subtotal, discount_amount,
                                   discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, client_key)
       values($1,'GEN-REV-1','invoice','sent',$2,current_date,current_date,'MWK',1,100,0,0,100,0,0,100,0,gen_random_uuid())
       returning id, total_amount, amount_paid, amount_due`, [biz, contact]);
    expect(Number(inv.amount_due)).toBe(100);

    const saleEntry = await one(
      `select public._ledgr_post_entry_keyed($1, 'invoice:'||$2||':sale', current_date, 'Invoice GEN-REV-1',
          'invoice', $2, 'MWK', 1, null, null,
          jsonb_build_array(
            jsonb_build_object('account_id', (select id from public.accounts where business_id=$1 and code='1131'),
                               'is_debit', true, 'amount', 100, 'amount_base', 100, 'description', 'Receivable'),
            jsonb_build_object('account_id', (select id from public.accounts where business_id=$1 and code='4112'),
                               'is_debit', false, 'amount', 100, 'amount_base', 100, 'description', 'Income'))) as id`,
      [biz, inv.id]);
    await db.client.query(`update public.invoices set journal_entry_id=$2 where id=$1`, [inv.id, saleEntry.id]);

    await asOwner(
      `select * from public.record_invoice_payment(
         jsonb_build_object('invoice_id', $1::uuid, 'business_id', $2::uuid, 'amount', 100,
                            'payment_date', current_date, 'currency', 'MWK', 'exchange_rate', 1,
                            'payment_method', 'bank_transfer', 'client_key', gen_random_uuid()),
         gen_random_uuid())`, [inv.id, biz]);
    const paid = await one(`select amount_paid, amount_due, status::text from public.invoices where id=$1`, [inv.id]);
    expect(Number(paid.amount_paid)).toBe(100);
    expect(Number(paid.amount_due)).toBe(0);          // generated, not written
    expect(paid.status).toBe('paid');

    const reversed = await asOwner(
      `select * from public.reverse_invoice_payment($1, $2, 'entered_in_error', 'generated-shape test', current_date)`,
      [inv.id, 'gen-rev-cmd-' + randomUUID()]);
    expect(reversed.amount_paid_after).toBeDefined();

    // The whole point: the value is right afterwards, and the command never
    // wrote the column (it would have raised 428C9 before this migration).
    const after = await one(`select amount_paid, amount_due, status::text from public.invoices where id=$1`, [inv.id]);
    expect(Number(after.amount_paid)).toBe(0);
    expect(Number(after.amount_due)).toBe(100);
    expect(after.status).toBe('sent');
    const row = await one(
      `select reversal_journal_entry_id, reversed_at from public.invoice_payments where invoice_id=$1`, [inv.id]);
    expect(row.reversal_journal_entry_id).toBeTruthy();
    expect(row.reversed_at).toBeTruthy();
  });

  test(meta('GENERATED-SHAPE.VOID-INVOICE',
    'void_invoice succeeds on the generated shape and leaves amount_due correct'), async () => {
    const inv = await one(
      `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
                                   issue_date, due_date, currency, exchange_rate, subtotal, discount_amount,
                                   discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, client_key)
       values($1,'GEN-VOID-1','invoice','sent',$2,current_date,current_date,'MWK',1,100,0,0,100,0,0,100,0,gen_random_uuid())
       returning id, amount_due`, [biz, contact]);
    const saleEntry = await one(
      `select public._ledgr_post_entry_keyed($1, 'invoice:'||$2||':sale', current_date, 'Invoice GEN-VOID-1',
          'invoice', $2, 'MWK', 1, null, null,
          jsonb_build_array(
            jsonb_build_object('account_id', (select id from public.accounts where business_id=$1 and code='1131'),
                               'is_debit', true, 'amount', 100, 'amount_base', 100, 'description', 'Receivable'),
            jsonb_build_object('account_id', (select id from public.accounts where business_id=$1 and code='4112'),
                               'is_debit', false, 'amount', 100, 'amount_base', 100, 'description', 'Income'))) as id`,
      [biz, inv.id]);
    await db.client.query(`update public.invoices set journal_entry_id=$2 where id=$1`, [inv.id, saleEntry.id]);

    const voided = await asOwner(
      `select * from public.void_invoice($1, $2, 'entered_in_error', 'generated-shape test', current_date)`,
      [inv.id, 'gen-void-' + randomUUID()]);
    expect(voided).toBeTruthy();
    const after = await one(`select status::text, amount_due from public.invoices where id=$1`, [inv.id]);
    expect(after.status).toBe('void');
    expect(Number(after.amount_due)).toBe(100);   // total - 0 paid, still generated
  });

  test(meta('GENERATED-SHAPE.CLAIM-SETTLEMENT',
    'settle_insurance_claim leaves amount_due generated and correct'), async () => {
    // The second command that assigned amount_due. It only touches the invoice
    // when the linked invoice is not void/credit_note and a claim amount
    // settles, so the fixture is built around that path.
    const invoice = await one(
      `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
                                   issue_date, due_date, currency, exchange_rate, subtotal, discount_amount,
                                   discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, client_key)
       values($1,'GEN-CLAIM-1','invoice','sent',$2,current_date,current_date,'MWK',1,100,0,0,100,0,0,100,0,gen_random_uuid())
       returning id, amount_due`, [biz, contact]);
    expect(Number(invoice.amount_due)).toBe(100);

    const patient = await one(
      `insert into public.patients(business_id, mrn, first_name, last_name)
       values($1,'MRN-GEN-1','Gen','Patient') returning id`, [biz]);
    const visit = await one(
      `insert into public.patient_visits(business_id, patient_id, visit_number)
       values($1,$2,'VST-GEN-1') returning id`, [biz, patient.id]);
    const provider = await one(
      `insert into public.insurance_providers(business_id, name, receivable_account_id, settlement_account_id)
       values($1,'Gen Insurer',
              (select id from public.accounts where business_id=$1 and code='1131'),
              (select id from public.accounts where business_id=$1 and code='1110')) returning id`, [biz]);
    const claim = await one(
      `insert into public.insurance_claims(business_id, visit_id, patient_id, provider_id, invoice_id,
                                           claim_number, total_bill_amount, insurer_claim_amount)
       values($1,$2,$3,$4,$5,'CLM-GEN-1',100,100) returning id`,
      [biz, visit.id, patient.id, provider.id, invoice.id]);

    // Settle the full claim: amount_paid goes 0 -> 100, so amount_due is driven
    // to 0 by the generation expression rather than by the command.
    await asOwner(
      `select public.settle_insurance_claim($1, $2, 100, 'REMITTANCE-1', null, null, null, null)`,
      [biz, claim.id]);

    const after = await one(
      `select amount_paid, amount_due, status::text from public.invoices where id=$1`, [invoice.id]);
    expect(Number(after.amount_paid)).toBe(100);
    expect(Number(after.amount_due)).toBe(0);        // generated
    expect(after.status).toBe('paid');
  });

  test(meta('GENERATED-SHAPE.ASSIGNMENT-REJECTED',
    'a writer that assigns amount_due fails with 428C9 on the generated shape'), async () => {
    // Prove the suite's premise: on this shape the statement both commands used
    // to run fails exactly as production fails it.
    const inv = await one(
      `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
                                   issue_date, currency, exchange_rate, subtotal, discount_amount,
                                   discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid)
       values($1,'GEN-PROBE-1','invoice','sent',$2,current_date,'MWK',1,100,0,0,100,0,0,100,0) returning id`, [biz, contact]);
    await db.client.query('begin');
    let code: string | undefined;
    try {
      await db.client.query(
        `update public.invoices set amount_paid = 0,
                amount_due = greatest(coalesce(total_amount,0) - 0, 0),
                status = 'sent' where id = $1`, [inv.id]);
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    await db.client.query('rollback');
    expect(code).toBe('428C9');
  });
});
