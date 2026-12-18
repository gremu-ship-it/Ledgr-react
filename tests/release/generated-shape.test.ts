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
import { afterAll, beforeAll, describe, expect, vi } from 'vitest';
import { evidenceSuite } from './evidence';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import {
  makeAmountDueGenerated, assignmentSqlState,
  makeNetBookValueGenerated, columnAssignmentSqlState,
} from '../support/generated-shape.mjs';

// One suite, one evidence artifact: the release gate maps one artifact to one
// .test.ts file, so both generated shapes report into the same file rather than
// teaching the gate a new shape. The ids keep them apart.
const test = evidenceSuite('generated-shape');
const meta = (id: string, expected: string, layer: string) => (
  { id, expected, source: 'tests/release/generated-shape.test.ts', remediation: 'R13', layer }
);
const AMOUNT_DUE_LAYER = 'real disposable PostgreSQL17 full migration replay; invoices.amount_due rebuilt as GENERATED ALWAYS; synthetic documents; authenticated command calls';

describe('production generated shape: amount_due is GENERATED ALWAYS', () => {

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
    'amount_due is GENERATED ALWAYS and assigning it raises 428C9, as on production', AMOUNT_DUE_LAYER), async () => {
    const report = await rebuild();
    expect(report.shape.is_generated).toBe('ALWAYS');
    expect(report.shape.generation_expression).toBe('(total_amount - amount_paid)');
    expect(report.viewsRebuilt).toContain('public.v_ar_ageing');
    // The exact failure production produces, from the exact statement shape the
    // two commands used.
    expect(await assignmentSqlState(db.client)).toBe('428C9');
  });

  test(meta('GENERATED-SHAPE.REVERSE-PAYMENT',
    'record_invoice_payment then reverse_invoice_payment leave amount_due generated and correct', AMOUNT_DUE_LAYER), async () => {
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
    'void_invoice succeeds on the generated shape and leaves amount_due correct', AMOUNT_DUE_LAYER), async () => {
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

  test(meta('GENERATED-SHAPE.VOID-AFTER-REVERSAL',
    'pay, reverse, then void header-only on the generated shape leaves amount_due correct', AMOUNT_DUE_LAYER), async () => {
    // The new sequence, on the shape where assigning amount_due is 428C9.
    //
    // A builder invoice has no sale journal: create_invoice_with_lines posts
    // nothing. record_invoice_payment still settles it, so after the reversal
    // the invoice is unpaid, unjournaled and has no stock — the header-only
    // case. void_invoice writes amount_paid = 0 there, which is exactly the
    // write whose omission (or whose being paired with amount_due) would be
    // invisible everywhere except on production's generated column.
    const inv = await one(
      `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
                                   issue_date, due_date, currency, exchange_rate, subtotal, discount_amount,
                                   discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, client_key)
       values($1,'GEN-VAR-1','invoice','sent',$2,current_date,current_date,'MWK',1,100,0,0,100,0,0,100,0,gen_random_uuid())
       returning id, amount_due`, [biz, contact]);
    expect(Number(inv.amount_due)).toBe(100);

    await asOwner(
      `select * from public.record_invoice_payment(
         jsonb_build_object('invoice_id', $1::uuid, 'business_id', $2::uuid, 'amount', 100,
                            'payment_date', current_date, 'currency', 'MWK', 'exchange_rate', 1,
                            'payment_method', 'bank_transfer', 'client_key', gen_random_uuid()),
         gen_random_uuid())`, [inv.id, biz]);
    const paid = await one(`select amount_paid, amount_due, status::text from public.invoices where id=$1`, [inv.id]);
    expect(Number(paid.amount_due)).toBe(0);
    expect(paid.status).toBe('paid');

    await asOwner(
      `select * from public.reverse_invoice_payment($1, $2, 'entered_in_error', 'generated-shape test', current_date)`,
      [inv.id, 'gen-var-rev-' + randomUUID()]);

    // Eligible, and eligible for the HEADER-ONLY reason — not for the old
    // void_invoice:paid that made the guided path a dead end. Read as the owner:
    // the gate is org-scoped, so an unscoped read answers not_found.
    const elig = await asOwner(
      `select eligible, shape, refusal_code from public.invoice_void_eligibility($1)`, [inv.id]);
    expect(elig.eligible).toBe(true);
    expect(elig.shape).toBe('header_only');
    expect(elig.refusal_code).toBeNull();

    const jeBefore = (await db.client.query(
      `select count(*)::int n from public.journal_entries where business_id=$1`, [biz])).rows[0].n;
    const voided = await asOwner(
      `select * from public.void_invoice($1, $2, 'entered_in_error', 'generated-shape test', current_date)`,
      [inv.id, 'gen-var-void-' + randomUUID()]);
    // Header-only posts nothing at all: there is no sale to mirror.
    expect(voided.sale_mirror_entry_id).toBeNull();
    expect(voided.receipt_mirror_entry_id).toBeNull();
    expect(voided.cogs_mirror_entry_id).toBeNull();

    const after = await one(`select status::text, amount_paid, amount_due from public.invoices where id=$1`, [inv.id]);
    expect(after.status).toBe('void');
    expect(Number(after.amount_paid)).toBe(0);
    expect(Number(after.amount_due)).toBe(100);   // total - 0 paid, still generated
    // Nothing was posted by the void: header-only means the entry count does
    // not move. The settlement and its reversal are already there, and a void
    // that thought it had a sale to mirror would add a third.
    expect((await db.client.query(
      `select count(*)::int n from public.journal_entries where business_id=$1`, [biz])).rows[0].n)
      .toBe(jeBefore);
  });

  test(meta('GENERATED-SHAPE.CLAIM-SETTLEMENT',
    'settle_insurance_claim leaves amount_due generated and correct', AMOUNT_DUE_LAYER), async () => {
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

  test(meta('GENERATED-SHAPE.INSURANCE-FALLBACK',
    'The insurance service missing-RPC fallback sends its actual update to a generated amount_due column, producing correct partial and paid balances',
    'real disposable PostgreSQL17 generated invoice shape; actual insurance service with synthetic Supabase adapter; privileged fixture SQL, not PostgREST or RLS'), async () => {
    let invoiceId = '';
    const invoiceUpdates: Record<string, unknown>[] = [];
    const fakeSupabase = {
      rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'RPC unavailable' } }),
      from: (table: string) => {
        let operation = 'select';
        let values: Record<string, unknown> = {};
        const filters: Record<string, unknown> = {};
        const resolve = async () => {
          if (table === 'insurance_claims' && operation === 'select') {
            return { data: { invoice_id: invoiceId, insurer_claim_amount: 90, status: 'submitted' }, error: null };
          }
          if (table === 'insurance_claims' && operation === 'update') return { data: null, error: null };
          if (table === 'invoices' && operation === 'select') {
            const row = await one('select id, total_amount, amount_paid, status from public.invoices where id=$1 and business_id=$2', [filters.id, filters.business_id]);
            return { data: row, error: null };
          }
          if (table === 'invoices' && operation === 'update') {
            invoiceUpdates.push(values);
            const keys = Object.keys(values);
            // Identifiers come from the service payload; reject anything unsafe.
            if (keys.some((key) => !/^[a-z_]+$/.test(key))) throw new Error('Unsafe update column');
            const assignments = keys.map((key, index) => `"${key}"=$${index + 1}`).join(', ');
            await db.client.query(`update public.invoices set ${assignments} where id=$${keys.length + 1} and business_id=$${keys.length + 2}`,
              [...keys.map((key) => values[key]), filters.id, filters.business_id]);
            return { data: null, error: null };
          }
          throw new Error(`Unexpected synthetic request: ${table} ${operation}`);
        };
        const builder = {
          select: () => builder,
          update: (input: Record<string, unknown>) => { operation = 'update'; values = input; return builder; },
          eq: (key: string, value: unknown) => { filters[key] = value; return builder; },
          single: resolve,
          then: (onFulfilled: (value: unknown) => unknown, onRejected: (reason: unknown) => unknown) =>
            resolve().then(onFulfilled, onRejected),
        };
        return builder;
      },
    };
    vi.doMock('@/lib/supabase', () => ({ supabase: fakeSupabase }));
    try {
      const { settleInsuranceClaim } = await import('../../src/services/insuranceService');
      for (const [startingPaid, expectedPaid, expectedDue, expectedStatus] of [
        [0, 90, 10, 'partially_paid'], [10, 100, 0, 'paid'],
      ] as const) {
        const invoice = await one(
          `insert into public.invoices(business_id, invoice_number, invoice_type, status, contact_id,
             issue_date, currency, exchange_rate, subtotal, discount_amount, discount_percent,
             taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, client_key)
           values($1,$2,'invoice','sent',$3,current_date,'MWK',1,100,0,0,100,0,0,100,$4,gen_random_uuid()) returning id`,
          [biz, `GEN-FALLBACK-${startingPaid}`, contact, startingPaid]);
        invoiceId = invoice.id;
        await settleInsuranceClaim(biz, randomUUID(), { settledAmount: 80, remittanceReference: 'TEST', disallowanceReason: 'tariff' });
        const after = await one('select amount_paid, amount_due, status::text from public.invoices where id=$1', [invoiceId]);
        expect(Number(after.amount_paid)).toBe(expectedPaid);
        expect(Number(after.amount_due)).toBe(expectedDue);
        expect(after.status).toBe(expectedStatus);
      }
      expect(invoiceUpdates).toHaveLength(2);
      for (const update of invoiceUpdates) expect(update).not.toHaveProperty('amount_due');
    } finally {
      vi.doUnmock('@/lib/supabase');
    }
  });

  test(meta('GENERATED-SHAPE.ASSIGNMENT-REJECTED',
    'a writer that assigns amount_due fails with 428C9 on the generated shape', AMOUNT_DUE_LAYER), async () => {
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

/**
 * The second generated column, and the shape of the three client writers.
 *
 * Production generates `fixed_assets.net_book_value`. Three payload builders in
 * the client name it anyway — the CSV import in AssetsPage, the importer in
 * dataImportService, and AssetRepository.revalue — so each raises 428C9 on
 * production and succeeds locally. This block rebuilds the column the same way
 * and drives the two insert paths plus the depreciation write that the
 * repository does support.
 */
describe('production generated shape: fixed_assets.net_book_value is GENERATED ALWAYS', () => {
  const LAYER = 'real disposable PostgreSQL17 full migration replay; fixed_assets.net_book_value rebuilt as GENERATED ALWAYS; synthetic assets';

  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let biz: string;
  let category: string;

  const one = async (sql: string, values: unknown[] = []) => (await db.client.query(sql, values)).rows[0];

  // Does the statement fail, and with which SQLSTATE? Run in a block so a
  // failure cannot leave a row behind.
  const sqlStateOf = async (sql: string, values: unknown[] = []) => {
    await db.client.query('begin');
    try {
      await db.client.query(sql, values);
      return null;
    } catch (e) {
      return (e as { code?: string }).code;
    } finally {
      await db.client.query('rollback');
    }
  };

  beforeAll(async () => {
    db = await createDatabaseFixture();
    biz = (await one(
      `insert into public.businesses
         (name, base_currency, coa_template, expense_next_number, invoice_next_number,
          payroll_next_number, financial_year_start, timezone, vat_registered)
       values ('Asset Gen Shape Ltd','MWK','mw','1','1','1','01-01','Africa/Blantyre',true) returning id`)).id;
    category = (await one(
      `insert into public.asset_categories
         (business_id, name, depreciation_method, residual_percent, useful_life_years, is_depreciable)
       values ($1,'Equipment','straight_line',10,5,true) returning id`, [biz])).id;
    await makeNetBookValueGenerated(db.client);
  }, 420_000);

  afterAll(async () => { await db?.cleanup(); });

  test(meta('FIXED-ASSETS.NBV-GENERATED',
    'net_book_value is GENERATED ALWAYS and assigning it on either path raises 428C9', LAYER),
  async () => {
    expect((await columnAssignmentSqlState(db.client, 'fixed_assets', 'net_book_value')))
      .toBe('428C9');
  });

  test(meta('FIXED-ASSETS.INSERT-WITH-NBV-REJECTED',
    'the CSV import payload shape raises 428C9 exactly as production does', LAYER),
  async () => {
    // The payload AssetsPage builds at the CSV import and dataImportService
    // builds in importFixedAssets: both send net_book_value.
    const code = await sqlStateOf(
      `insert into public.fixed_assets
         (business_id, category_id, asset_number, name, acquisition_date, acquisition_cost,
          residual_value, useful_life_years, depreciation_method, depreciation_start_date,
          accumulated_depreciation, net_book_value, status, is_active, is_depreciable)
       values ($1,$2,'GEN-NBV-1','Generator', current_date, 1000, 100, 5, 'straight_line',
               current_date, 200, 800, 'active', true, true)`, [biz, category]);
    expect(code).toBe('428C9');
  });

  test(meta('FIXED-ASSETS.INSERT-WITHOUT-NBV-ACCEPTED',
    'the same insert without net_book_value succeeds and the column is computed', LAYER),
  async () => {
    const row = await one(
      `insert into public.fixed_assets
         (business_id, category_id, asset_number, name, acquisition_date, acquisition_cost,
          residual_value, useful_life_years, depreciation_method, depreciation_start_date,
          accumulated_depreciation, status, is_active, is_depreciable)
       values ($1,$2,'GEN-NBV-2','Generated', current_date, 1000, 100, 5, 'straight_line',
               current_date, 200, 'active', true, true)
       returning acquisition_cost, accumulated_depreciation, net_book_value`, [biz, category]);
    expect(Number(row.net_book_value)).toBe(800);
  });

  test(meta('FIXED-ASSETS.REVALUE-REJECTED',
    'AssetRepository.revalue payload raises 428C9; the same update without it is accepted', LAYER),
  async () => {
    const asset = await one(
      `insert into public.fixed_assets
         (business_id, category_id, asset_number, name, acquisition_date, acquisition_cost,
          residual_value, useful_life_years, depreciation_method, depreciation_start_date,
          accumulated_depreciation, status, is_active, is_depreciable)
       values ($1,$2,'GEN-NBV-3','Revalued', current_date, 1000, 100, 5, 'straight_line',
               current_date, 200, 'active', true, true) returning id`, [biz, category]);

    // Exactly the update AssetRepository.revalue issues.
    expect(await sqlStateOf(
      `update public.fixed_assets
          set revaluation_date = current_date, revalued_amount = 1200,
              revaluation_surplus_account = null, net_book_value = 1200
        where id = $1`, [asset.id])).toBe('428C9');

    // Without it: the audit trail fields land, and net_book_value follows cost.
    const ok = await one(
      `update public.fixed_assets
          set revaluation_date = current_date, revalued_amount = 1200
        where id = $1 returning net_book_value, revalued_amount`, [asset.id]);
    expect(Number(ok.revalued_amount)).toBe(1200);
    expect(Number(ok.net_book_value)).toBe(800);   // still generated from cost
  });

  test(meta('FIXED-ASSETS.NO-CLIENT-PAYLOAD',
    'no client payload builder names net_book_value in a write, so none can raise 428C9', LAYER),
  async () => {
    // The database tests above prove the SHAPE rejects an assignment. This one
    // proves the three payload builders do not make it: without this, reverting
    // any of them to send `net_book_value` would leave every test green, because
    // they assert on SQL written in the test, not on the client source.
    const { readFileSync } = await import('node:fs');
    const sources: [string, string][] = [
      ['src/pages/AssetsPage.tsx', 'AssetsPage fixed-asset handlers'],
      ['src/services/dataImportService.ts', 'importFixedAssets'],
      ['src/services/fixedAssetImportService.ts', 'submitFixedAssetImport'],
      ['src/services/nativeCsvImportService.ts', 'importFixedAssets'],
      ['src/dal/repositories/AssetRepository.ts', 'revalue'],
      ['supabase/migrations/20270304000000_atomic_fixed_asset_import.sql', 'import_fixed_assets_batch'],
    ];
    for (const [file, what] of sources) {
      const text = readFileSync(file, 'utf8');
      // Every mention must be a comment or a read. An assignment is `: value` in
      // an object literal or `= value` in an UPDATE, which is what 428C9 rejects.
      const offenders = text.split('\n')
        .map((line, i) => ({ line: line.trim(), n: i + 1 }))
        .filter(({ line }) =>
          /^\s*(net_book_value|depreciable_amount)\s*[:,=]/.test(line)
          || /^\s*(net_book_value|depreciable_amount)\s*$/.test(line),
        )
        .filter(({ line }) => !line.startsWith('//') && !line.startsWith('--'));
      expect({ file, what, offenders }).toEqual({ file, what, offenders: [] });
    }
  });

  test(meta('FIXED-ASSETS.DEPRECIATION-NEVER-ASSIGNED',
    'the depreciation path writes accumulated_depreciation only, and net_book_value follows it', LAYER),
  async () => {
    const asset = await one(
      `insert into public.fixed_assets
         (business_id, category_id, asset_number, name, acquisition_date, acquisition_cost,
          residual_value, useful_life_years, depreciation_method, depreciation_start_date,
          accumulated_depreciation, status, is_active, is_depreciable)
       values ($1,$2,'GEN-NBV-4','Depreciated', current_date, 1000, 100, 5, 'straight_line',
               current_date, 0, 'active', true, true) returning id`, [biz, category]);

    // What AssetRepository.recordDepreciation issues. It deliberately does not
    // name net_book_value — the comment there says so — so it works on both
    // shapes.
    const after = await one(
      `update public.fixed_assets
          set accumulated_depreciation = 200
        where id = $1 returning accumulated_depreciation, net_book_value`, [asset.id]);
    expect(Number(after.accumulated_depreciation)).toBe(200);
    expect(Number(after.net_book_value)).toBe(800);
  });
});
