import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDatabaseFixture } from './database.mjs';

type DbFixture = Awaited<ReturnType<typeof createDatabaseFixture>>;

describe('WP-16 (DEF-15): dispense_prescription_item stock_movements & FEFO/COGS/concurrency', () => {
  let db: DbFixture;
  let bizId: string;
  let ownerId: string;
  let pharmacistId: string;
  let mainBranchId: string;
  let locationId: string;
  let productId: string;
  let batchEarlyId: string;
  let batchLateId: string;
  let rxItemId: string;
  let raceBatchId: string;
  let raceItem1Id: string;
  let raceItem2Id: string;

  beforeAll(async () => {
    db = await createDatabaseFixture();
    ownerId = randomUUID();
    pharmacistId = randomUUID();
    const patientId = randomUUID();
    const visitId = randomUUID();
    const rxId = randomUUID();
    const raceRxId = randomUUID();

    await db.client.query('insert into auth.users(id, email) values($1, $2), ($3, $4)', [
      ownerId,
      'wp16-owner@example.invalid',
      pharmacistId,
      'wp16-pharm@example.invalid',
    ]);

    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerId],
    );

    bizId = (
      await db.client.query(
        "select public.create_business_with_owner('WP16 Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;

    mainBranchId = (await db.client.query(
      "insert into public.branches(business_id, name, code, is_active) values($1, 'WP16 Dispensary', 'WP16', true) returning id",
      [bizId],
    )).rows[0].id as string;
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, 'supervisor', 'pharmacist', $3, true)",
      [bizId, pharmacistId, mainBranchId],
    );

    // Mirror LocationRepository.setDefault: clear the business's existing default.
    await db.client.query(
      'update public.inventory_locations set is_default = false where business_id = $1 and is_default = true',
      [bizId],
    );
    locationId = (
      await db.client.query(
        "insert into public.inventory_locations(business_id, branch_id, name, is_default, is_active) values($1, $2, 'Main Dispensary', true, true) returning id",
        [bizId, mainBranchId],
      )
    ).rows[0].id;
    const defaults = await db.client.query(
      'select id from public.inventory_locations where business_id = $1 and is_default = true',
      [bizId],
    );
    expect(defaults.rows.map((row: { id: string }) => row.id)).toEqual([locationId]);

    productId = (
      await db.client.query(
        "insert into public.products(business_id, name, sku, product_type, unit_of_measure, currency, sale_price, cost_price, purchase_price, healthcare_item_type, is_dispensable, track_inventory, sales_tax_code, purchase_tax_code, is_active) values($1, 'Amoxicillin 500mg', 'AMOX-500', 'product', 'pack', 'MWK', 65, 40, 40, 'drug', true, true, 'none', 'none', true) returning id",
        [bizId],
      )
    ).rows[0].id;

    // Seed opening subledger stock = 10 @ 40
    await db.client.query(
      'insert into public.inventory_balances(business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost) values($1, $2, $3, 10, 0, 40)',
      [bizId, productId, locationId],
    );

    batchEarlyId = (
      await db.client.query(
        "insert into public.medication_batches(business_id, branch_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, 'Amoxicillin 500mg', 'AMOX-EARLY', '2027-06-01', 10, 40) returning id",
        [bizId, mainBranchId, productId],
      )
    ).rows[0].id;

    batchLateId = (
      await db.client.query(
        "insert into public.medication_batches(business_id, branch_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, 'Amoxicillin 500mg', 'AMOX-LATE', '2028-12-31', 10, 40) returning id",
        [bizId, mainBranchId, productId],
      )
    ).rows[0].id;

    await db.client.query(
      "insert into public.patients(id, business_id, mrn, first_name, last_name) values($1, $2, 'MRN-WP16-1', 'Test', 'Patient')",
      [patientId, bizId],
    );
    await db.client.query(
      "insert into public.patient_visits(id, business_id, branch_id, patient_id, visit_number, stage) values($1, $2, $3, $4, 'VIS-WP16-1', 'at_pharmacy')",
      [visitId, bizId, mainBranchId, patientId],
    );
    await db.client.query(
      "insert into public.prescriptions(id, business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, $5, 'pending')",
      [rxId, bizId, visitId, patientId, ownerId],
    );
    rxItemId = (
      await db.client.query(
        "insert into public.prescription_items(prescription_id, product_id, medication_name, dosage, frequency, duration_days, quantity, unit_price, quantity_dispensed, is_dispensed) values($1, $2, 'Amoxicillin 500mg', '500mg', 'TDS', 5, 5, 65, 0, false) returning id",
        [rxId, productId],
      )
    ).rows[0].id;

    // Race 5b setup: a second product/batch with exactly 2 on hand and two open prescription items of qty 2
    const raceProdId = (
      await db.client.query(
        "insert into public.products(business_id, name, sku, product_type, unit_of_measure, currency, sale_price, cost_price, purchase_price, healthcare_item_type, is_dispensable, track_inventory, sales_tax_code, purchase_tax_code, is_active) values($1, 'Ceftriaxone 1g', 'CEF-1G', 'product', 'vial', 'MWK', 120, 50, 50, 'drug', true, true, 'none', 'none', true) returning id",
        [bizId],
      )
    ).rows[0].id;
    await db.client.query(
      'insert into public.inventory_balances(business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost) values($1, $2, $3, 2, 0, 50)',
      [bizId, raceProdId, locationId],
    );
    raceBatchId = (
      await db.client.query(
        "insert into public.medication_batches(business_id, branch_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, 'Ceftriaxone 1g', 'CEF-RACE-1', '2028-06-01', 2, 50) returning id",
        [bizId, mainBranchId, raceProdId],
      )
    ).rows[0].id;
    await db.client.query(
      "insert into public.prescriptions(id, business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, $5, 'pending')",
      [raceRxId, bizId, visitId, patientId, ownerId],
    );
    raceItem1Id = (
      await db.client.query(
        "insert into public.prescription_items(prescription_id, product_id, medication_name, dosage, frequency, duration_days, quantity, unit_price, quantity_dispensed, is_dispensed) values($1, $2, 'Ceftriaxone 1g', '1g', 'OD', 2, 2, 120, 0, false) returning id",
        [raceRxId, raceProdId],
      )
    ).rows[0].id;
    raceItem2Id = (
      await db.client.query(
        "insert into public.prescription_items(prescription_id, product_id, medication_name, dosage, frequency, duration_days, quantity, unit_price, quantity_dispensed, is_dispensed) values($1, $2, 'Ceftriaxone 1g', '1g', 'OD', 2, 2, 120, 0, false) returning id",
        [raceRxId, raceProdId],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  it('every public function inserting into stock_movements explicitly specifies movement_date', async () => {
    const res = await db.client.query(`
      select p.proname, pg_get_functiondef(p.oid) as def
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind in ('f', 'p')
        and pg_get_functiondef(p.oid) ilike '%insert into%stock_movements%'
    `);

    const missing: string[] = [];
    for (const row of res.rows) {
      const matches = [
        ...String(row.def).matchAll(/insert\s+into\s+(?:public\.)?stock_movements\s*\(([^)]*)\)/gi),
      ];
      if (matches.length === 0) {
        missing.push(`${row.proname}(unparseable)`);
      }
      for (const m of matches) {
        if (!/movement_date/i.test(m[1])) {
          missing.push(row.proname);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('enforces FEFO, dispenses 2 @ on-hand 10 (batch 10->8, subledger 10->8), and posts balanced COGS journal', async () => {
    // FEFO: trying later-expiring batch first must fail
    await expect(
      db.asRole('authenticated', pharmacistId, (c: any) =>
        c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5)', [
          bizId,
          rxItemId,
          batchLateId,
          2,
          'Late batch attempt',
        ]),
      ),
    ).rejects.toThrow(/earliest-expiring/i);

    // Dispense 2 from earliest-expiring batch (commits)
    const rpcRes = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5) as val', [
        bizId,
        rxItemId,
        batchEarlyId,
        2,
        'FEFO dispense 2',
      ]),
    );
    const payload = rpcRes.rows[0].val;
    expect(payload.quantityDispensed).toBe(2);
    expect(payload.batchQuantityRemaining).toBe(8);
    expect(payload.cogsAmount).toBe(80);

    const batchRow = (
      await db.client.query('select quantity_on_hand from public.medication_batches where id = $1', [
        batchEarlyId,
      ])
    ).rows[0];
    expect(Number(batchRow.quantity_on_hand)).toBe(8);

    const balRow = (
      await db.client.query(
        'select quantity_on_hand from public.inventory_balances where business_id = $1 and product_id = $2 and location_id = $3',
        [bizId, productId, locationId],
      )
    ).rows[0];
    expect(Number(balRow.quantity_on_hand)).toBe(8);

    const moveRow = (
      await db.client.query(
        "select quantity, movement_date, unit_cost from public.stock_movements where business_id = $1 and source_type = 'dispensation' and source_id::text = $2",
        [bizId, payload.dispensationId],
      )
    ).rows[0];
    expect(moveRow).toBeTruthy();
    expect(Number(moveRow.quantity)).toBe(-2);
    expect(moveRow.movement_date).toBeTruthy();

    const dispRow = (
      await db.client.query('select journal_entry_id from public.dispensation_records where id = $1', [
        payload.dispensationId,
      ])
    ).rows[0];
    expect(dispRow.journal_entry_id).toBeTruthy();

    const lines = (
      await db.client.query(
        'select jl.is_debit, jl.amount_base, a.code from public.journal_lines jl join public.accounts a on a.id = jl.account_id where jl.journal_entry_id = $1',
        [dispRow.journal_entry_id],
      )
    ).rows as Array<{ is_debit: boolean; amount_base: number | string; code: string }>;
    const debits = lines.filter((l) => l.is_debit).reduce((s: number, l) => s + Number(l.amount_base), 0);
    const credits = lines.filter((l) => !l.is_debit).reduce((s: number, l) => s + Number(l.amount_base), 0);
    expect(debits).toBe(80);
    expect(credits).toBe(80);
    expect(lines.some((l) => l.code === '5100' && l.is_debit)).toBe(true);
    expect(lines.some((l) => l.code === '1141' && !l.is_debit)).toBe(true);
  });

  it('race 5b: two concurrent dispenses on batch with qty=2 allow exactly one winner and leave on_hand = 0', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    try {
      const [r1, r2] = await Promise.allSettled([
        c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5) as val', [
            bizId,
            raceItem1Id,
            raceBatchId,
            2,
            'Race caller 1',
          ]),
        ),
        c3.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5) as val', [
            bizId,
            raceItem2Id,
            raceBatchId,
            2,
            'Race caller 2',
          ]),
        ),
      ]);

      const ok = [r1, r2].filter((r) => r.status === 'fulfilled');
      const fail = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(fail).toHaveLength(1);
      expect(String(fail[0].reason?.message ?? fail[0].reason)).toMatch(/Insufficient stock/i);

      const batchQty = (
        await db.client.query('select quantity_on_hand from public.medication_batches where id = $1', [
          raceBatchId,
        ])
      ).rows[0].quantity_on_hand;
      expect(Number(batchQty)).toBe(0);
    } finally {
      await c2.close();
      await c3.close();
    }
  });

  it('WP-06 (DEF-04e): receive_medication_batch atomically posts stock + Dr 1141/Cr 2114 GL on open period and rolls back completely on closed period', async () => {
    const periodId = (
      await db.client.query(
        "insert into public.accounting_periods(business_id, name, period_start, period_end, is_closed) values($1, 'Jan 2025', '2025-01-01', '2025-01-31', false) returning id",
        [bizId],
      )
    ).rows[0].id as string;

    const c2 = await db.createSecondClient();
    try {
      await c2.commitAsRole('authenticated', ownerId, (c: any) =>
        c.query("select public.close_accounting_period($1, 'Month end close')", [periodId]),
      );

      // 1. Closed period must fail closed and leave zero batch, movement, or GL rows.
      await expect(
        c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query(
            'select public.receive_medication_batch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)',
            [
              bizId,
              'Amoxicillin 500mg',
              'AMOX-CLOSED-WP06',
              12,
              '2028-12-31',
              productId,
              40,
              '2025-01-15',
              null,
              null,
              null,
              mainBranchId,
            ],
          ),
        ),
      ).rejects.toThrow(/closed/i);

      expect(
        (
          await db.client.query(
            "select count(*)::int as cnt from public.medication_batches where business_id = $1 and batch_number = 'AMOX-CLOSED-WP06'",
            [bizId],
          )
        ).rows[0].cnt,
      ).toBe(0);
      expect(
        (
          await db.client.query(
            "select count(*)::int as cnt from public.stock_movements where business_id = $1 and reference = 'BATCH-AMOX-CLOSED-WP06'",
            [bizId],
          )
        ).rows[0].cnt,
      ).toBe(0);

      // 2. Open period succeeds atomically for branch-assigned pharmacist, updating batch, subledger, and GL.
      const beforeQty = Number(
        (
          await db.client.query(
            'select quantity_on_hand from public.inventory_balances where business_id = $1 and product_id = $2 and location_id = $3',
            [bizId, productId, locationId],
          )
        ).rows[0].quantity_on_hand,
      );
      const today = new Date().toISOString().slice(0, 10);
      const received = (
        await c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query(
            'select public.receive_medication_batch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) as res',
            [
              bizId,
              'Amoxicillin 500mg',
              'AMOX-OPEN-WP06',
              5,
              '2028-12-31',
              productId,
              40,
              today,
              null,
              null,
              null,
              mainBranchId,
            ],
          ),
        )
      ).rows[0].res;

      expect(received.batch_number).toBe('AMOX-OPEN-WP06');
      expect(received.journal_entry_id).toBeTruthy();

      const afterQty = Number(
        (
          await db.client.query(
            'select quantity_on_hand from public.inventory_balances where business_id = $1 and product_id = $2 and location_id = $3',
            [bizId, productId, locationId],
          )
        ).rows[0].quantity_on_hand,
      );
      expect(afterQty).toBe(beforeQty + 5);

      const glLines = (
        await db.client.query(
          'select jl.is_debit, jl.amount_base, a.code from public.journal_lines jl join public.accounts a on a.id = jl.account_id where jl.journal_entry_id = $1',
          [received.journal_entry_id],
        )
      ).rows;
      expect(glLines.some((l: any) => l.code === '1141' && l.is_debit && Number(l.amount_base) === 200)).toBe(true);
      expect(glLines.some((l: any) => l.code === '2114' && !l.is_debit && Number(l.amount_base) === 200)).toBe(true);
    } finally {
      await c2.close();
    }
  });
});
