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
    await db.client.query('update public.invoices set visit_id = $1 where id = $2', [visitId, invoiceId]);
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
      const claimItems = JSON.stringify([{
        category: 'consultation',
        description: 'Outpatient consultation',
        grossAmount: 100,
        patientShare: 20,
        insurerShare: 80,
      }]);
      const result = await c.query(
        `select public.create_claim_for_visit(
          $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,NULL::uuid,
          $6::text,NULL::text,NULL::text,NULL::text,
          $7::numeric,$8::numeric,$9::numeric,$10::jsonb
        ) as claim`,
        [bizId, visitId, patientId, providerId, invoiceId, 'CLM-WP10-0001', 100, 20, 80, claimItems],
      );
      const id = result.rows[0].claim.id;
      await c.query("select public.transition_insurance_claim_status($1,$2,'approved',null)", [bizId, id]);
      return id;
    });

    // Direct application-role inserts cannot manufacture a settled claim;
    // item edits/deletes are command-only as well.
    const directSettledInsert = await db.asRole('authenticated', billingClerkId,
      `insert into public.insurance_claims(
         business_id,visit_id,patient_id,provider_id,claim_number,total_bill_amount,
         patient_copay_amount,insurer_claim_amount,settled_amount,status
       ) values($1,$2,$3,$4,'CLM-WP10-DIRECT-SETTLED',100,20,80,80,'settled') returning id`,
      [bizId, visitId, patientId, providerId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(directSettledInsert.code === '42501' || directSettledInsert.rowCount === 0).toBe(true);
    const directItemInsert = await db.asRole('authenticated', billingClerkId,
      `insert into public.insurance_claim_items(
         business_id,claim_id,service_category,item_description,gross_amount,patient_share,insurer_share
       ) values($1,$2,'other','raw insert',1,0,1) returning id`,
      [bizId, claimId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(directItemInsert.code === '42501' || directItemInsert.rowCount === 0).toBe(true);
    const claimItemId = (await db.client.query(
      'select id from public.insurance_claim_items where claim_id=$1 order by created_at,id limit 1', [claimId],
    )).rows[0].id as string;
    const directItemUpdate = await db.asRole('authenticated', billingClerkId,
      "update public.insurance_claim_items set item_description='raw edit' where id=$1 returning id", [claimItemId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(directItemUpdate.code === '42501' || directItemUpdate.rowCount === 0).toBe(true);
    const directItemDelete = await db.asRole('authenticated', billingClerkId,
      'delete from public.insurance_claim_items where id=$1 returning id', [claimItemId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(directItemDelete.code === '42501' || directItemDelete.rowCount === 0).toBe(true);
    expect((await db.client.query(
      'select item_description from public.insurance_claim_items where id=$1', [claimItemId],
    )).rows[0].item_description).toBe('Outpatient consultation');

    const linkedClaim = Number(
      (
        await db.client.query(
          'select count(*)::int as cnt from public.insurance_claims where business_id = $1 and id = $2 and invoice_id = $3',
          [bizId, claimId, invoiceId],
        )
      ).rows[0].cnt,
    );
    expect(linkedClaim).toBe(1);

    // Inject a synthetic late invoice-write failure after the function has
    // posted its journal and updated the claim. PostgreSQL must roll all three
    // effects back together; this test runs only in the disposable fixture.
    await db.client.query(`
      create or replace function public._r13_fail_claim_settlement_invoice_update()
      returns trigger language plpgsql as $$
      begin
        if new.id = '${invoiceId}'::uuid and new.amount_paid is distinct from old.amount_paid then
          raise exception 'R13 injected late settlement failure' using errcode='P0001';
        end if;
        return new;
      end $$;
    `);
    await db.client.query(`
      create trigger _r13_fail_claim_settlement_invoice_update
      after update on public.invoices
      for each row execute function public._r13_fail_claim_settlement_invoice_update()
    `);
    try {
      await expect(db.asRole('authenticated', billingClerkId,
        'select public.settle_insurance_claim($1,$2,$3,$4,$5,$6,$7,$8)',
        [bizId, claimId, 75, 'EFT-WP10-ROLLBACK', 'Injected write failure', arAcctId, bankAcctId, writeOffAcctId],
      )).rejects.toMatchObject({ code: 'P0001' });
    } finally {
      await db.client.query('drop trigger if exists _r13_fail_claim_settlement_invoice_update on public.invoices');
      await db.client.query('drop function if exists public._r13_fail_claim_settlement_invoice_update()');
    }
    expect((await db.client.query(
      'select status,settled_amount from public.insurance_claims where id=$1', [claimId],
    )).rows[0]).toEqual({ status: 'approved', settled_amount: '0.00' });
    const invoiceAfterInjectedFailure = (await db.client.query(
      'select amount_paid,amount_due from public.invoices where id=$1', [invoiceId],
    )).rows[0];
    expect(Number(invoiceAfterInjectedFailure.amount_paid)).toBe(0);
    expect(Number(invoiceAfterInjectedFailure.amount_due)).toBe(80);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.journal_entries where business_id=$1 and posting_key=$2',
      [bizId, `insurance-claim-settlement:${claimId}`],
    )).rows[0].count)).toBe(0);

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

    const retry = await db.commitAsRole('authenticated', billingClerkId, async (c: any) =>
      (await c.query(
        'select public.settle_insurance_claim($1,$2,$3,$4,$5,$6,$7,$8) as res',
        [bizId, claimId, 75, 'EFT-WP10-01', 'Tariff cap', arAcctId, bankAcctId, writeOffAcctId],
      )).rows[0].res,
    );
    expect(retry.idempotent).toBe(true);
    expect(retry.settlement_journal_entry_id).toBe(settleRes.settlement_journal_entry_id);
    expect(Number((await db.client.query(
      "select count(*)::int as count from public.journal_entries where business_id=$1 and posting_key=$2",
      [bizId, `insurance-claim-settlement:${claimId}`],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.journal_lines where journal_entry_id=$1',
      [settleRes.settlement_journal_entry_id],
    )).rows[0].count)).toBe(3);

    await expect(db.asRole('authenticated', billingClerkId,
      'select public.settle_insurance_claim($1,$2,$3,$4,$5,$6,$7,$8)',
      [bizId, claimId, 74, 'EFT-WP10-CHANGED', 'Tariff cap', arAcctId, bankAcctId, writeOffAcctId],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.asRole('authenticated', billingClerkId,
      "select public.transition_insurance_claim_status($1,$2,'approved',null)", [bizId, claimId]
    )).rejects.toMatchObject({ code: '23514' });

    const rawUpdate = await db.asRole('authenticated', billingClerkId,
      'update public.insurance_claims set settled_amount=0 where id=$1 returning id', [claimId]
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawUpdate.code === '42501' || rawUpdate.rowCount === 0).toBe(true);
    const finalClaim = (await db.client.query(
      'select status,settled_amount,settlement_request_hash,settlement_journal_entry_id from public.insurance_claims where id=$1',
      [claimId],
    )).rows[0];
    expect(finalClaim.status).toBe('settled');
    expect(Number(finalClaim.settled_amount)).toBe(75);
    expect(finalClaim.settlement_request_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(finalClaim.settlement_journal_entry_id).toBe(settleRes.settlement_journal_entry_id);
  });

  it('serializes conflicting settlements from independent overlapping PostgreSQL sessions', async () => {
    const raceVisitId = (await db.client.query(
      "insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,'outpatient','in_billing',current_date) returning id",
      [bizId, branchId, patientId, `VIS-WP10-RACE-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;
    const raceInvoiceId = (await db.client.query(
      "insert into public.invoices(business_id,contact_id,branch_id,invoice_type,invoice_number,status,issue_date,due_date,currency,original_currency,exchange_rate,original_amount,functional_currency,functional_amount,subtotal,taxable_amount,discount_amount,discount_percent,vat_amount,wht_amount,total_amount,amount_paid,amount_due,created_by) values($1,$2,$3,'sales',$4,'sent',current_date,current_date,'MWK','MWK',1,80,'MWK',80,80,80,0,0,0,0,80,0,80,$5) returning id",
      [bizId, contactId, branchId, `INV-WP10-RACE-${randomUUID().slice(0, 8)}`, ownerId],
    )).rows[0].id as string;
    await db.client.query('update public.invoices set visit_id=$1 where id=$2', [raceVisitId, raceInvoiceId]);
    await db.client.query('update public.patient_visits set invoice_id=$1 where id=$2', [raceInvoiceId, raceVisitId]);

    const raceClaimId = await db.commitAsRole('authenticated', billingClerkId, async (c: any) => {
      const claimItems = JSON.stringify([{
        category: 'consultation', description: 'Race consultation',
        grossAmount: 100, patientShare: 20, insurerShare: 80,
      }]);
      const created = await c.query(
        `select public.create_claim_for_visit(
          $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,NULL::uuid,
          $6::text,NULL::text,NULL::text,NULL::text,
          $7::numeric,$8::numeric,$9::numeric,$10::jsonb
        ) as claim`,
        [bizId, raceVisitId, patientId, providerId, raceInvoiceId,
          `CLM-WP10-RACE-${randomUUID().slice(0, 8)}`, 100, 20, 80, claimItems],
      );
      const id = created.rows[0].claim.id as string;
      await c.query("select public.transition_insurance_claim_status($1,$2,'approved',null)", [bizId, id]);
      return id;
    });

    const first = await db.createSecondClient();
    const second = await db.createSecondClient();
    expect(first.client).not.toBe(second.client);
    expect(first.client.processID).not.toBe(second.client.processID);
    let contender: Promise<any> | undefined;
    try {
      // Hold the claim row in one independent session, then start the competing
      // settlement in another and observe it waiting on PostgreSQL's row lock.
      await first.client.query('begin');
      await first.client.query('select id from public.insurance_claims where id=$1 for update', [raceClaimId]);
      await first.client.query(
        "select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)",
        [billingClerkId],
      );
      await first.client.query('set local role authenticated');
      contender = second.commitAsRole('authenticated', billingClerkId, async (c: any) =>
        (await c.query(
          'select public.settle_insurance_claim($1,$2,$3,$4,$5,$6,$7,$8) as result',
          [bizId, raceClaimId, 70, 'RACE-REMIT-B', 'Competing tariff', arAcctId, bankAcctId, writeOffAcctId],
        )).rows[0].result,
      );

      let observedLockWait = false;
      const deadline = Date.now() + 5000;
      while (!observedLockWait && Date.now() < deadline) {
        const activity = await db.client.query(
          'select state,wait_event_type from pg_stat_activity where pid=$1', [second.client.processID],
        );
        observedLockWait = activity.rows[0]?.wait_event_type === 'Lock';
        if (!observedLockWait) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(observedLockWait).toBe(true);

      const firstSettlement = (await first.client.query(
        'select public.settle_insurance_claim($1,$2,$3,$4,$5,$6,$7,$8) as result',
        [bizId, raceClaimId, 75, 'RACE-REMIT-A', 'Winning tariff', arAcctId, bankAcctId, writeOffAcctId],
      )).rows[0].result;
      expect(firstSettlement.status).toBe('settled');
      await first.commitTx();
      const competingOutcome = await Promise.allSettled([contender]);
      expect(competingOutcome[0].status).toBe('rejected');
      if (competingOutcome[0].status === 'rejected') {
        expect(competingOutcome[0].reason).toMatchObject({ code: '23514' });
      }

      const persisted = (await db.client.query(
        'select status,settled_amount,remittance_reference,settlement_journal_entry_id from public.insurance_claims where id=$1',
        [raceClaimId],
      )).rows[0];
      expect(persisted.status).toBe('settled');
      expect(Number(persisted.settled_amount)).toBe(75);
      expect(persisted.remittance_reference).toBe('RACE-REMIT-A');
      expect(persisted.settlement_journal_entry_id).toBeTruthy();
      expect(Number((await db.client.query(
        'select count(*)::int as count from public.journal_entries where business_id=$1 and posting_key=$2',
        [bizId, `insurance-claim-settlement:${raceClaimId}`],
      )).rows[0].count)).toBe(1);
      expect((await db.client.query(
        'select amount_paid,amount_due,status from public.invoices where id=$1', [raceInvoiceId],
      )).rows[0]).toEqual({ amount_paid: '80.00', amount_due: '0.00', status: 'paid' });
    } finally {
      await first.rollbackTx();
      if (contender) await Promise.allSettled([contender]);
      await first.close();
      await second.close();
    }
  });
});
