import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDatabaseFixture } from './database.mjs';

type DbFixture = Awaited<ReturnType<typeof createDatabaseFixture>>;

describe('WP-16 (DEF-15): dispense_prescription_item stock_movements & FEFO/COGS/concurrency', () => {
  let db: DbFixture;
  let bizId: string;
  let foreignBusinessId: string;
  let foreignProductId: string;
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

    const foreignOwnerId = randomUUID();
    await db.client.query('insert into auth.users(id,email) values($1,$2)', [
      foreignOwnerId, 'wp16-foreign-owner@example.invalid',
    ]);
    await db.client.query(
      "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
      [foreignOwnerId],
    );
    foreignBusinessId = (await db.client.query(
      "select public.create_business_with_owner('WP16 Foreign Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    )).rows[0].id as string;
    foreignProductId = (await db.client.query(
      "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,purchase_tax_code,is_active) values($1,'Synthetic Foreign Medication','WP16-FOREIGN-DRUG','product','unit','MWK',100,50,50,'drug',true,true,'none','none',true) returning id",
      [foreignBusinessId],
    )).rows[0].id as string;
    await db.client.query(
      "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
      [ownerId],
    );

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
        "insert into public.medication_batches(business_id, branch_id, location_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, $4, 'Amoxicillin 500mg', 'AMOX-EARLY', '2027-06-01', 10, 40) returning id",
        [bizId, mainBranchId, locationId, productId],
      )
    ).rows[0].id;

    batchLateId = (
      await db.client.query(
        "insert into public.medication_batches(business_id, branch_id, location_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, $4, 'Amoxicillin 500mg', 'AMOX-LATE', '2028-12-31', 10, 40) returning id",
        [bizId, mainBranchId, locationId, productId],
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
        "insert into public.medication_batches(business_id, branch_id, location_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, $3, $4, 'Ceftriaxone 1g', 'CEF-RACE-1', '2028-06-01', 2, 50) returning id",
        [bizId, mainBranchId, locationId, raceProdId],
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

  const createDispenseCase = async (label: string, unitCost: number) => {
    const medicationName = `Synthetic ${label} medication`;
    const product = (await db.client.query(
      `insert into public.products(
         business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,
         purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,
         purchase_tax_code,is_active
       ) values($1,$2,$3,'product','unit','MWK',100,$4,$4,'drug',true,true,'none','none',true)
       returning id`,
      [bizId, medicationName, `R13-${label}-${randomUUID().slice(0, 8)}`, unitCost],
    )).rows[0];
    const pId = product.id as string;
    await db.client.query(
      'insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values($1,$2,$3,2,0,$4)',
      [bizId, pId, locationId, unitCost],
    );
    const batch = (await db.client.query(
      `insert into public.medication_batches(
         business_id,branch_id,location_id,product_id,medication_name,batch_number,
         quantity_received,quantity_on_hand,unit_cost,expiry_date
       ) values($1,$2,$3,$4,$5,$6,2,2,$7,current_date+365) returning id`,
      [bizId, mainBranchId, locationId, pId, medicationName, `R13-${label}-${randomUUID()}`, unitCost],
    )).rows[0];
    const patientId = randomUUID();
    const visitId = randomUUID();
    const prescriptionId = randomUUID();
    const itemId = randomUUID();
    await db.client.query(
      'insert into public.patients(id,business_id,mrn,first_name,last_name) values($1,$2,$3,$4,$5)',
      [patientId, bizId, `R13-${label}-${randomUUID().slice(0, 8)}`, 'Synthetic', label],
    );
    await db.client.query(
      "insert into public.patient_visits(id,business_id,branch_id,patient_id,visit_number,stage) values($1,$2,$3,$4,$5,'at_pharmacy')",
      [visitId, bizId, mainBranchId, patientId, `R13-${label}-${randomUUID().slice(0, 8)}`],
    );
    await db.client.query(
      "insert into public.prescriptions(id,business_id,branch_id,visit_id,patient_id,doctor_id,status) values($1,$2,$3,$4,$5,$6,'pending')",
      [prescriptionId, bizId, mainBranchId, visitId, patientId, ownerId],
    );
    await db.client.query(
      `insert into public.prescription_items(
         id,prescription_id,product_id,medication_name,dosage,frequency,duration_days,
         quantity,unit_price,quantity_dispensed,is_dispensed
       ) values($1,$2,$3,$4,'1 unit','once',1,1,100,0,false)`,
      [itemId, prescriptionId, pId, medicationName],
    );
    return { medicationName, productId: pId, batchId: batch.id as string, itemId, prescriptionId };
  };

  const expectDispenseRolledBack = async (fixture: Awaited<ReturnType<typeof createDispenseCase>>, key: string, notes: string) => {
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [fixture.batchId],
    )).rows[0].quantity_on_hand)).toBe(2);
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
      [bizId, fixture.productId, locationId],
    )).rows[0].quantity_on_hand)).toBe(2);
    expect((await db.client.query(
      'select quantity_dispensed,is_dispensed from public.prescription_items where id=$1', [fixture.itemId],
    )).rows[0]).toEqual({ quantity_dispensed: '0.00', is_dispensed: false });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.dispensation_records where prescription_item_id=$1',
      [fixture.itemId],
    )).rows[0].count)).toBe(0);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.stock_movements where business_id=$1 and source_type=\'dispensation\' and notes=$2',
      [bizId, `Pharmacy dispense: ${fixture.medicationName}`],
    )).rows[0].count)).toBe(0);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.journal_entries where business_id=$1 and description=$2',
      [bizId, `Cost of drugs dispensed — ${notes}`],
    )).rows[0].count)).toBe(0);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.healthcare_dispense_requests where business_id=$1 and client_key=$2',
      [bizId, key],
    )).rows[0].count)).toBe(0);
  };

  it('every public function inserting into stock_movements explicitly specifies movement_date', async () => {
    const res = await db.client.query(`
      select p.proname, pg_get_functiondef(p.oid) as def
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind in ('f', 'p')
        and pg_get_functiondef(p.oid) ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?stock_movements[[:space:]]*[(]'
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
        c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5, $6)', [
          bizId,
          rxItemId,
          batchLateId,
          2,
          randomUUID(),
          'Late batch attempt',
        ]),
      ),
    ).rejects.toThrow(/earliest-expiring/i);

    // Dispense 2 from earliest-expiring batch (commits), then replay the same
    // key as a network retry. The server returns the original journal link and
    // must not move stock or post a second COGS entry.
    const dispenseKey = randomUUID();
    const dispenseArgs = [bizId, rxItemId, batchEarlyId, 2, dispenseKey, 'FEFO dispense 2'];
    const rpcRes = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5, $6) as val', dispenseArgs),
    );
    const payload = rpcRes.rows[0].val;
    expect(payload.quantityDispensed).toBe(2);
    expect(payload.batchQuantityRemaining).toBe(8);
    expect(payload.cogsAmount).toBe(80);
    expect(payload.idempotent).toBe(false);
    const retry = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5, $6) as val', dispenseArgs),
    );
    expect(retry.rows[0].val).toMatchObject({
      dispensationId: payload.dispensationId,
      journalEntryId: payload.journalEntryId,
      idempotent: true,
    });
    await expect(db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
        bizId, rxItemId, batchEarlyId, 1, dispenseKey, 'Changed payload retry',
      ]),
    )).rejects.toThrow(/already used with different input/i);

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

  it('invokes the six-argument replacement through its five-argument path with p_notes defaulted', async () => {
    const fixture = await createDispenseCase('default-notes', 12);
    const clientKey = randomUUID();
    const result = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5) as val', [
        bizId, fixture.itemId, fixture.batchId, 1, clientKey,
      ]),
    );
    const payload = result.rows[0].val;
    expect(payload).toMatchObject({ quantityDispensed: 1, batchQuantityRemaining: 1, cogsAmount: 12, idempotent: false });

    const persisted = (await db.client.query(
      `select r.client_key::text, r.request_hash, d.journal_entry_id::text,
              b.quantity_on_hand::numeric batch_remaining,
              ib.quantity_on_hand::numeric subledger_remaining,
              sm.quantity::numeric movement_quantity,
              je.description
         from public.healthcare_dispense_requests r
         join public.dispensation_records d on d.id=(r.result->>'dispensationId')::uuid
         join public.medication_batches b on b.id=r.batch_id
         join public.inventory_balances ib on ib.business_id::text=r.business_id::text
           and ib.product_id=$2 and ib.location_id=$3
         join public.stock_movements sm on sm.business_id::text=r.business_id::text
           and sm.source_type='dispensation' and sm.source_id::text=d.id::text
         join public.journal_entries je on je.id=d.journal_entry_id
        where r.business_id::text=$1::text and r.client_key::text=$4::text`,
      [bizId, fixture.productId, locationId, clientKey],
    )).rows[0];
    expect(persisted.client_key).toBe(clientKey);
    expect(Number(persisted.batch_remaining)).toBe(1);
    expect(Number(persisted.subledger_remaining)).toBe(1);
    expect(Number(persisted.movement_quantity)).toBe(-1);
    expect(persisted.request_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(persisted.journal_entry_id).toBeTruthy();
    expect(persisted.description).toMatch(/^Cost of drugs dispensed \(/);
  });

  it('requires explicit same-business product identity and never resolves a product by medication name', async () => {
    const missing = await createDispenseCase('name-only-unlinked', 50);
    await db.client.query('update public.medication_batches set product_id=null where id=$1', [missing.batchId]);
    await db.client.query('update public.prescription_items set product_id=null where id=$1', [missing.itemId]);
    const missingKey = randomUUID();
    const missingError = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
        bizId, missing.itemId, missing.batchId, 1, missingKey, 'Name-only must not map',
      ]),
    ).then(() => null, (error: any) => error);
    expect(missingError?.code).toBe('P0002');
    expect(missingError?.message).toMatch(/linked inventory product is required/i);
    await expectDispenseRolledBack(missing, missingKey, 'Name-only must not map');
    expect((await db.client.query(
      'select b.product_id as batch_product_id,pi.product_id as prescription_product_id from public.medication_batches b cross join public.prescription_items pi where b.id=$1 and pi.id=$2',
      [missing.batchId, missing.itemId],
    )).rows[0]).toEqual({ batch_product_id: null, prescription_product_id: null });

    // Correct the missing link through a synthetic, explicit catalogue mapping.
    // The failed request wrote no idempotency row, so the same key can retry.
    await db.client.query('update public.medication_batches set product_id=$2 where id=$1', [
      missing.batchId, missing.productId,
    ]);
    const correctedRetry = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as val', [
        bizId, missing.itemId, missing.batchId, 1, missingKey, 'Name-only must not map',
      ]),
    );
    expect(correctedRetry.rows[0].val).toMatchObject({
      productId: missing.productId,
      idempotent: false,
    });
    const correctedLinks = (await db.client.query(
      'select b.product_id as batch_product_id,pi.product_id as prescription_product_id from public.medication_batches b cross join public.prescription_items pi where b.id=$1 and pi.id=$2',
      [missing.batchId, missing.itemId],
    )).rows[0];
    expect(correctedLinks).toEqual({ batch_product_id: missing.productId, prescription_product_id: null });
  });

  it('rejects cross-business and conflicting product links before any dispense write', async () => {
    for (const linkSide of ['batch', 'prescription'] as const) {
      const fixture = await createDispenseCase(`cross-business-${linkSide}`, 50);
      if (linkSide === 'batch') {
        await db.client.query('update public.medication_batches set product_id=$2 where id=$1', [
          fixture.batchId, foreignProductId,
        ]);
        await db.client.query('update public.prescription_items set product_id=null where id=$1', [fixture.itemId]);
      } else {
        await db.client.query('update public.medication_batches set product_id=null where id=$1', [fixture.batchId]);
        await db.client.query('update public.prescription_items set product_id=$2 where id=$1', [
          fixture.itemId, foreignProductId,
        ]);
      }
      const key = randomUUID();
      const error = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
        c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
          bizId, fixture.itemId, fixture.batchId, 1, key, `Cross-business ${linkSide} link`,
        ]),
      ).then(() => null, (caught: any) => caught);
      expect(error?.code).toBe('23503');
      expect(error?.message).toMatch(/not active and available in this business/i);
      await expectDispenseRolledBack(fixture, key, `Cross-business ${linkSide} link`);
    }

    const conflict = await createDispenseCase('conflicting-batch-link', 50);
    const other = await createDispenseCase('conflicting-prescription-link', 50);
    await db.client.query('update public.prescription_items set product_id=$2 where id=$1', [
      conflict.itemId, other.productId,
    ]);
    const conflictKey = randomUUID();
    const conflictError = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
        bizId, conflict.itemId, conflict.batchId, 1, conflictKey, 'Conflicting approved links',
      ]),
    ).then(() => null, (caught: any) => caught);
    expect(conflictError?.code).toBe('23514');
    expect(conflictError?.message).toMatch(/does not match the product linked to this prescription item/i);
    await expectDispenseRolledBack(conflict, conflictKey, 'Conflicting approved links');

    for (const invalidKind of ['generic', 'inactive-drug'] as const) {
      const fixture = await createDispenseCase(`invalid-catalogue-${invalidKind}`, 50);
      const invalidProductId = (await db.client.query(
        invalidKind === 'generic'
          ? "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,is_dispensable,track_inventory,sales_tax_code,purchase_tax_code,is_active) values($1,$2,$3,'product','unit','MWK',100,50,50,false,true,'none','none',true) returning id"
          : "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,purchase_tax_code,is_active) values($1,$2,$3,'product','unit','MWK',100,50,50,'drug',true,true,'none','none',false) returning id",
        [bizId, `Invalid ${invalidKind} medication`, `R13-INVALID-${invalidKind}-${randomUUID().slice(0, 8)}`],
      )).rows[0].id as string;
      await db.client.query('update public.medication_batches set product_id=$2 where id=$1', [
        fixture.batchId, invalidProductId,
      ]);
      await db.client.query('update public.prescription_items set product_id=null where id=$1', [fixture.itemId]);
      const invalidKey = randomUUID();
      const invalidError = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
        c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
          bizId, fixture.itemId, fixture.batchId, 1, invalidKey, `Invalid ${invalidKind} product`,
        ]),
      ).then(() => null, (caught: any) => caught);
      expect(invalidError?.code).toBe('23503');
      expect(invalidError?.message).toMatch(/not active and available in this business drug catalogue/i);
      await expectDispenseRolledBack(fixture, invalidKey, `Invalid ${invalidKind} product`);
    }
  });

  it('accepts an explicit same-business mapping on either the batch or prescription item without backfilling the other', async () => {
    for (const mappingSide of ['batch', 'prescription'] as const) {
      const fixture = await createDispenseCase(`approved-${mappingSide}-mapping`, 50);
      if (mappingSide === 'batch') {
        await db.client.query('update public.prescription_items set product_id=null where id=$1', [fixture.itemId]);
      } else {
        await db.client.query('update public.medication_batches set product_id=null where id=$1', [fixture.batchId]);
      }
      const result = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
        c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as val', [
          bizId, fixture.itemId, fixture.batchId, 1, randomUUID(), `Explicit ${mappingSide} mapping`,
        ]),
      );
      expect(result.rows[0].val.productId).toBe(fixture.productId);
      const links = (await db.client.query(
        'select b.product_id as batch_product_id,pi.product_id as prescription_product_id from public.medication_batches b cross join public.prescription_items pi where b.id=$1 and pi.id=$2',
        [fixture.batchId, fixture.itemId],
      )).rows[0];
      expect(links).toEqual(mappingSide === 'batch'
        ? { batch_product_id: fixture.productId, prescription_product_id: null }
        : { batch_product_id: null, prescription_product_id: fixture.productId });
    }
  });

  it('fails closed on an inactive batch location, rolls back, and permits the same-key retry after location verification', async () => {
    const fixture = await createDispenseCase('inactive-location', 50);
    const key = randomUUID();
    const notes = 'Retry after location verification';
    await db.client.query('update public.inventory_locations set is_active=false where id=$1', [locationId]);
    try {
      const error = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
        c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
          bizId, fixture.itemId, fixture.batchId, 1, key, notes,
        ]),
      ).then(() => null, (caught: any) => caught);
      expect(error?.code).toBe('23514');
      expect(error?.message).toMatch(/location is inactive or does not match/i);
      await expectDispenseRolledBack(fixture, key, notes);
    } finally {
      await db.client.query('update public.inventory_locations set is_active=true where id=$1', [locationId]);
    }
    const retried = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as val', [
        bizId, fixture.itemId, fixture.batchId, 1, key, notes,
      ]),
    );
    expect(retried.rows[0].val).toMatchObject({ productId: fixture.productId, idempotent: false });
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [fixture.batchId],
    )).rows[0].quantity_on_hand)).toBe(1);
  });

  it('fails closed and rolls back all dispense writes when either required COGS account is missing', async () => {
    for (const missing of [
      { code: '1141', message: /inventory account/i },
      { code: '5100', message: /COGS account/i },
    ]) {
      const fixture = await createDispenseCase(`missing-${missing.code}`, 50);
      const key = randomUUID();
      const notes = `Missing required account ${missing.code}`;
      const disabled = await db.client.query(
        'update public.accounts set is_active=false where business_id=$1 and code=$2 returning id',
        [bizId, missing.code],
      );
      expect(disabled.rowCount).toBe(1);
      try {
        const outcome = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
            bizId, fixture.itemId, fixture.batchId, 1, key, notes,
          ]),
        ).then(() => null, (error: any) => error);
        expect(outcome?.code).toBe('23514');
        expect(outcome?.message).toMatch(missing.message);
        await expectDispenseRolledBack(fixture, key, notes);
      } finally {
        await db.client.query(
          'update public.accounts set is_active=true where business_id=$1 and code=$2',
          [bizId, missing.code],
        );
      }
    }
  });

  it('preserves valid zero-cost dispense and retries without creating a journal', async () => {
    const fixture = await createDispenseCase('zero-cost', 0);
    const key = randomUUID();
    const notes = 'Synthetic zero-cost dispense';
    const args = [bizId, fixture.itemId, fixture.batchId, 1, key, notes];
    const first = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as val', args),
    );
    expect(first.rows[0].val).toMatchObject({ cogsAmount: 0, journalEntryId: null, idempotent: false });
    const retry = await db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as val', args),
    );
    expect(retry.rows[0].val).toMatchObject({
      dispensationId: first.rows[0].val.dispensationId,
      cogsAmount: 0,
      journalEntryId: null,
      idempotent: true,
    });
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [fixture.batchId],
    )).rows[0].quantity_on_hand)).toBe(1);
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
      [bizId, fixture.productId, locationId],
    )).rows[0].quantity_on_hand)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.dispensation_records where prescription_item_id=$1 and journal_entry_id is null',
      [fixture.itemId],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.stock_movements where business_id=$1 and source_type=\'dispensation\' and notes=$2',
      [bizId, `Pharmacy dispense: ${fixture.medicationName}`],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.journal_entries where business_id=$1 and description=$2',
      [bizId, `Cost of drugs dispensed — ${notes}`],
    )).rows[0].count)).toBe(0);
  });

  it('blocks generic drug movements and atomically adjusts one validated batch with idempotent stock and GL side effects', async () => {
    const key = randomUUID();
    const movementDate = new Date().toISOString().slice(0, 10);
    const genericDrugPayload = {
      business_id: bizId,
      location_id: locationId,
      kind: 'adjustment',
      client_key: randomUUID(),
      movement_date: movementDate,
      movement_type: 'adjustment_in',
      reference: 'GENERIC-DRUG-BYPASS',
      notes: 'Must use batch adjustment',
      lines: [{ product_id: productId, quantity: 1, unit_cost: 40 }],
    };
    await expect(db.asRole('authenticated', pharmacistId,
      'select public.record_inventory_journal_movement($1::jsonb)', [JSON.stringify(genericDrugPayload)]
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.asRole('authenticated', pharmacistId,
      'select public.record_inventory_journal_movement($1::jsonb)', [JSON.stringify({
        business_id: bizId, location_id: locationId, client_key: randomUUID(), movement_date: movementDate,
        lines: [{ product_id: '00000000-0000-4000-8000-000000000001', quantity: 1, unit_cost: 1 }],
      })]
    )).rejects.toMatchObject({ code: '22023' });
    await expect(db.asRole('authenticated', pharmacistId,
      'select public.adjust_medication_batch_stock($1,$2,$3::numeric,$4,$5,$6)',
      [bizId, batchLateId, 'NaN', 'Non-finite adjustment', movementDate, randomUUID()],
    )).rejects.toMatchObject({ code: '22023' });
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [batchLateId],
    )).rows[0].quantity_on_hand)).toBe(10);

    const otherBranchId = (await db.client.query(
      "insert into public.branches(business_id,name,code,is_active) values($1,'Remote Dispensary','REMOTE',true) returning id",
      [bizId],
    )).rows[0].id as string;
    const otherLocationId = (await db.client.query(
      "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'Remote Store',false,true) returning id",
      [bizId, otherBranchId],
    )).rows[0].id as string;
    const otherBatchId = (await db.client.query(
      "insert into public.medication_batches(business_id,branch_id,location_id,product_id,medication_name,batch_number,quantity_received,quantity_on_hand,unit_cost,expiry_date) values($1,$2,$3,$4,'Remote Amoxicillin','AMOX-REMOTE',0,3,40,'2028-12-31') returning id",
      [bizId, otherBranchId, otherLocationId, productId],
    )).rows[0].id as string;
    const deniedKey = randomUUID();
    await expect(db.asRole('authenticated', pharmacistId,
      'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6)',
      [bizId, otherBatchId, -1, 'Cross-branch attempt', movementDate, deniedKey],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'update public.medication_batches set location_id=$2 where id=$1', [otherBatchId, locationId],
    )).rejects.toMatchObject({ code: '42501' });
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [otherBatchId],
    )).rows[0].quantity_on_hand)).toBe(3);
    expect(Number((await db.client.query(
      "select count(*)::int as count from public.stock_movements where business_id=$1 and source_type='stock_adjustment' and source_id=$2",
      [bizId, deniedKey],
    )).rows[0].count)).toBe(0);

    // The batch's stated receipt cost is 35, but this location carries the item
    // at 40. An outflow must persist/post the valuation cost used by the stock
    // subledger (40), not let the caller's stale batch cost create drift.
    await db.client.query('update public.medication_batches set unit_cost=35 where id=$1', [batchLateId]);
    const invokeAdjustment = () => db.commitAsRole('authenticated', pharmacistId, async (c: any) =>
      (await c.query(
        'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6) as result',
        [bizId, batchLateId, -1, 'Cycle-count correction', movementDate, key],
      )).rows[0].result,
    );
    const adjusted = await invokeAdjustment();
    expect(adjusted.idempotent).toBe(false);
    expect(adjusted.movement_ids).toHaveLength(1);
    expect(adjusted.journal_entry_id).toBeTruthy();
    const movement = (await db.client.query(
      `select sm.quantity,sm.unit_cost,sm.movement_type,sm.source_id,sm.location_id,il.branch_id
         from public.stock_movements sm
         join public.inventory_locations il on il.id=sm.location_id
        where sm.id=$1`,
      [adjusted.movement_ids[0]],
    )).rows[0];
    expect(Number(movement.quantity)).toBe(-1);
    expect(Number(movement.unit_cost)).toBe(40);
    expect(movement.movement_type).toBe('adjustment_out');
    expect(movement.source_id).toBe(key);
    expect(movement.location_id).toBe(locationId);
    expect(movement.branch_id).toBe(mainBranchId);
    const batch = (await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [batchLateId],
    )).rows[0];
    expect(Number(batch.quantity_on_hand)).toBe(9);
    const balance = (await db.client.query(
      'select quantity_on_hand,average_cost from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
      [bizId, productId, locationId],
    )).rows[0];
    expect(Number(balance.quantity_on_hand)).toBe(7);
    expect(Number(balance.average_cost)).toBe(40);
    const journalLines = await db.client.query(
      'select is_debit,amount_base from public.journal_lines where journal_entry_id=$1',
      [adjusted.journal_entry_id],
    );
    expect(journalLines.rows.reduce((sum: number, line: any) => sum + Number(line.amount_base), 0)).toBe(80);
    expect(journalLines.rows.filter((line: any) => line.is_debit).reduce((sum: number, line: any) => sum + Number(line.amount_base), 0)).toBe(40);
    expect(journalLines.rows.filter((line: any) => !line.is_debit).reduce((sum: number, line: any) => sum + Number(line.amount_base), 0)).toBe(40);

    const replay = await invokeAdjustment();
    expect(replay.idempotent).toBe(true);
    expect(replay.adjustment_id).toBe(adjusted.adjustment_id);
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [batchLateId],
    )).rows[0].quantity_on_hand)).toBe(9);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.healthcare_medication_batch_adjustments where business_id=$1 and client_key=$2',
      [bizId, key],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      "select count(*)::int as count from public.stock_movements where business_id=$1 and source_type='stock_adjustment' and source_id=$2",
      [bizId, key],
    )).rows[0].count)).toBe(1);
  });

  it('serializes concurrent independent medication-batch adjustments without lost quantity, movement, or journal effects', async () => {
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const movementDate = new Date().toISOString().slice(0, 10);
    const beforeBatch = Number((await db.client.query(
      'select quantity_on_hand from public.medication_batches where id=$1', [batchLateId],
    )).rows[0].quantity_on_hand);
    const beforeBalance = Number((await db.client.query(
      'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
      [bizId, productId, locationId],
    )).rows[0].quantity_on_hand);

    const first = await db.createSecondClient();
    const second = await db.createSecondClient();
    expect(first.client).not.toBe(second.client);
    expect(first.client.processID).not.toBe(second.client.processID);
    let contender: Promise<any> | undefined;
    try {
      await first.client.query('begin');
      await first.client.query('select id from public.medication_batches where id=$1 for update', [batchLateId]);
      await first.client.query(
        "select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)",
        [pharmacistId],
      );
      await first.client.query('set local role authenticated');
      contender = second.commitAsRole('authenticated', pharmacistId, async (c: any) =>
        (await c.query(
          'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6) as result',
          [bizId, batchLateId, -1, 'Concurrent count correction B', movementDate, secondKey],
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

      const firstResult = (await first.client.query(
        'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6) as result',
        [bizId, batchLateId, -1, 'Concurrent count correction A', movementDate, firstKey],
      )).rows[0].result;
      await first.commitTx();
      const secondOutcome = await Promise.allSettled([contender]);
      expect(secondOutcome[0].status).toBe('fulfilled');
      const secondResult = secondOutcome[0].status === 'fulfilled' ? secondOutcome[0].value : null;
      expect(firstResult.idempotent).toBe(false);
      expect(secondResult?.idempotent).toBe(false);
      expect(firstResult.movement_ids).toHaveLength(1);
      expect(secondResult?.movement_ids).toHaveLength(1);
      expect(firstResult.journal_entry_id).toBeTruthy();
      expect(secondResult?.journal_entry_id).toBeTruthy();

      expect(Number((await db.client.query(
        'select quantity_on_hand from public.medication_batches where id=$1', [batchLateId],
      )).rows[0].quantity_on_hand)).toBe(beforeBatch - 2);
      expect(Number((await db.client.query(
        'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
        [bizId, productId, locationId],
      )).rows[0].quantity_on_hand)).toBe(beforeBalance - 2);
      const movements = (await db.client.query(
        `select sm.source_id,sm.quantity,sm.location_id,il.branch_id
           from public.stock_movements sm join public.inventory_locations il on il.id=sm.location_id
          where sm.business_id=$1 and sm.source_type='stock_adjustment' and sm.source_id::text=any($2::text[])
          order by sm.source_id`,
        [bizId, [firstKey, secondKey]],
      )).rows;
      expect(movements).toHaveLength(2);
      expect(movements.every((row: any) => Number(row.quantity) === -1 && row.location_id === locationId && row.branch_id === mainBranchId)).toBe(true);
      expect(Number((await db.client.query(
        'select count(*)::int as count from public.healthcare_medication_batch_adjustments where business_id=$1 and client_key=any($2::uuid[])',
        [bizId, [firstKey, secondKey]],
      )).rows[0].count)).toBe(2);
      const journalIds = [firstResult.journal_entry_id, secondResult.journal_entry_id];
      const journalBalance = (await db.client.query(
        'select count(distinct journal_entry_id)::int as journals, sum(case when is_debit then amount_base else 0 end)::numeric as debits, sum(case when not is_debit then amount_base else 0 end)::numeric as credits from public.journal_lines where journal_entry_id=any($1::uuid[])',
        [journalIds],
      )).rows[0];
      expect(journalBalance.journals).toBe(2);
      expect(Number(journalBalance.debits)).toBe(Number(journalBalance.credits));
    } finally {
      await first.rollbackTx();
      if (contender) await Promise.allSettled([contender]);
      await first.close();
      await second.close();
    }
  });

  it('race 5b: independent overlapping dispense sessions leave one consistent persisted stock and journal effect', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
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
      const dispense = (clientWrap: any, itemId: string, note: string) => {
        const clientKey = randomUUID();
        return clientWrap.commitAsRole('authenticated', pharmacistId, async (c: any) => {
          await startTogether();
          return (await c.query('select public.dispense_prescription_item($1, $2, $3, $4, $5, $6) as val', [
            bizId, itemId, raceBatchId, 2, clientKey, note,
          ])).rows[0].val;
        });
      };
      const [r1, r2] = await Promise.allSettled([
        dispense(c2, raceItem1Id, 'Race caller 1'),
        dispense(c3, raceItem2Id, 'Race caller 2'),
      ]);

      const ok = [r1, r2].filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
      const fail = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(fail).toHaveLength(1);
      expect(String(fail[0].reason?.message ?? fail[0].reason)).toMatch(/Insufficient stock/i);
      const successful = ok[0].value;
      expect(successful.dispensationId).toBeTruthy();
      expect(successful.journalEntryId).toBeTruthy();

      const batch = (await db.client.query(
        'select quantity_on_hand from public.medication_batches where id=$1',
        [raceBatchId],
      )).rows[0];
      expect(Number(batch.quantity_on_hand)).toBe(0);
      const balance = (await db.client.query(
        'select quantity_on_hand, quantity_reserved from public.inventory_balances where business_id=$1 and product_id=(select product_id from public.medication_batches where id=$2) and location_id=$3',
        [bizId, raceBatchId, locationId],
      )).rows[0];
      expect(Number(balance.quantity_on_hand)).toBe(0);
      expect(Number(balance.quantity_reserved)).toBe(0);

      const persistedDispensations = await db.client.query(
        'select id, prescription_item_id, quantity_dispensed, journal_entry_id from public.dispensation_records where business_id=$1 and prescription_item_id=any($2::uuid[])',
        [bizId, [raceItem1Id, raceItem2Id]],
      );
      expect(persistedDispensations.rows).toHaveLength(1);
      expect(persistedDispensations.rows[0]).toMatchObject({
        id: successful.dispensationId,
        prescription_item_id: successful.prescriptionItemId,
        journal_entry_id: successful.journalEntryId,
      });
      expect(Number(persistedDispensations.rows[0].quantity_dispensed)).toBe(2);

      const movements = await db.client.query(
        "select id, quantity from public.stock_movements where business_id=$1 and source_type='dispensation' and source_id=$2",
        [bizId, successful.dispensationId],
      );
      expect(movements.rows).toHaveLength(1);
      expect(Number(movements.rows[0].quantity)).toBe(-2);
      const journal = await db.client.query(
        'select count(*)::int as count from public.journal_entries where id=$1 and business_id=$2',
        [successful.journalEntryId, bizId],
      );
      expect(Number(journal.rows[0].count)).toBe(1);
      const journalLines = await db.client.query(
        'select is_debit, amount_base from public.journal_lines where journal_entry_id=$1',
        [successful.journalEntryId],
      );
      expect(journalLines.rows).toHaveLength(2);
      expect(journalLines.rows.filter((line: any) => line.is_debit).reduce((sum: number, line: any) => sum + Number(line.amount_base), 0)).toBe(100);
      expect(journalLines.rows.filter((line: any) => !line.is_debit).reduce((sum: number, line: any) => sum + Number(line.amount_base), 0)).toBe(100);

      const rxItems = await db.client.query(
        'select id, quantity_dispensed, is_dispensed from public.prescription_items where id=any($1::uuid[]) order by id',
        [[raceItem1Id, raceItem2Id]],
      );
      expect(rxItems.rows.filter((item: any) => item.is_dispensed)).toHaveLength(1);
      expect(rxItems.rows.filter((item: any) => !item.is_dispensed)).toHaveLength(1);
      const winningRxItem = rxItems.rows.find((item: any) => item.id === successful.prescriptionItemId);
      expect(winningRxItem.is_dispensed).toBe(true);
      expect(Number(winningRxItem.quantity_dispensed)).toBe(2);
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
    const today = new Date().toISOString().slice(0, 10);
    const receive = (c: any, batchNumber: string, selectedProductId: string | null, selectedLocationId: string | null) =>
      c.query(
        'select public.receive_medication_batch($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
        [bizId, 'Amoxicillin 500mg', batchNumber, 5, '2028-12-31', selectedProductId,
          selectedLocationId, 40, today, null, null, null, mainBranchId],
      );
    try {
      await expect(c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
        receive(c, 'AMOX-NO-LOCATION-WP06', productId, null),
      )).rejects.toThrow(/explicit pharmacy inventory location/i);
      await expect(c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
        receive(c, 'AMOX-NO-PRODUCT-WP06', null, locationId),
      )).rejects.toThrow(/explicit same-business medication product/i);
      expect(Number((await db.client.query(
        "select count(*)::int as count from public.medication_batches where business_id=$1 and batch_number in ('AMOX-NO-LOCATION-WP06','AMOX-NO-PRODUCT-WP06')",
        [bizId],
      )).rows[0].count)).toBe(0);
      expect(Number((await db.client.query(
        "select count(*)::int as count from public.stock_movements where business_id=$1 and reference in ('BATCH-AMOX-NO-LOCATION-WP06','BATCH-AMOX-NO-PRODUCT-WP06')",
        [bizId],
      )).rows[0].count)).toBe(0);

      const genericProductId = (await db.client.query(
        "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,is_dispensable,track_inventory,sales_tax_code,purchase_tax_code,is_active) values($1,'Amoxicillin 500mg','WP06-GENERIC-AMOX','product','pack','MWK',65,40,40,false,true,'none','none',true) returning id",
        [bizId],
      )).rows[0].id as string;
      const inactiveProductId = (await db.client.query(
        "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,purchase_tax_code,is_active) values($1,'Inactive Amoxicillin','WP06-INACTIVE-AMOX','product','pack','MWK',65,40,40,'drug',true,true,'none','none',false) returning id",
        [bizId],
      )).rows[0].id as string;
      const otherBranchId = (await db.client.query(
        "insert into public.branches(business_id,name,code,is_active) values($1,'WP06 Other Branch','WP06-OTHER',true) returning id",
        [bizId],
      )).rows[0].id as string;
      const otherBranchLocationId = (await db.client.query(
        "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'WP06 Other Store',false,true) returning id",
        [bizId, otherBranchId],
      )).rows[0].id as string;
      const inactiveLocationId = (await db.client.query(
        "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'WP06 Inactive Store',false,false) returning id",
        [bizId, mainBranchId],
      )).rows[0].id as string;
      const rejectedReceipts = [
        { batchNumber: 'AMOX-GENERIC-PRODUCT-WP06', selectedProductId: genericProductId, selectedLocationId: locationId, reason: /active drug catalogue item/i },
        { batchNumber: 'AMOX-FOREIGN-PRODUCT-WP06', selectedProductId: foreignProductId, selectedLocationId: locationId, reason: /active drug catalogue item/i },
        { batchNumber: 'AMOX-INACTIVE-PRODUCT-WP06', selectedProductId: inactiveProductId, selectedLocationId: locationId, reason: /active drug catalogue item/i },
        { batchNumber: 'AMOX-CROSS-BRANCH-LOCATION-WP06', selectedProductId: productId, selectedLocationId: otherBranchLocationId, reason: /active and belong to this business and branch/i },
        { batchNumber: 'AMOX-INACTIVE-LOCATION-WP06', selectedProductId: productId, selectedLocationId: inactiveLocationId, reason: /active and belong to this business and branch/i },
      ];
      for (const rejected of rejectedReceipts) {
        await expect(c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          receive(c, rejected.batchNumber, rejected.selectedProductId, rejected.selectedLocationId),
        )).rejects.toThrow(rejected.reason);
      }
      const rejectedBatchNumbers = rejectedReceipts.map((receipt) => receipt.batchNumber);
      expect(Number((await db.client.query(
        'select count(*)::int as count from public.medication_batches where business_id=$1 and batch_number=any($2::text[])',
        [bizId, rejectedBatchNumbers],
      )).rows[0].count)).toBe(0);
      expect(Number((await db.client.query(
        'select count(*)::int as count from public.stock_movements where business_id=$1 and reference=any($2::text[])',
        [bizId, rejectedBatchNumbers.map((number) => `BATCH-${number}`)],
      )).rows[0].count)).toBe(0);
      expect(Number((await db.client.query(
        "select count(*)::int as count from public.journal_entries where business_id::text=$1::text and source_type='medication_batch' and source_id::text in (select id::text from public.medication_batches where business_id::text=$1::text and batch_number=any($2::text[]))",
        [bizId, rejectedBatchNumbers],
      )).rows[0].count)).toBe(0);

      await c2.commitAsRole('authenticated', ownerId, (c: any) =>
        c.query("select public.close_accounting_period($1, 'Month end close')", [periodId]),
      );

      // 1. Closed period must fail closed and leave zero batch, movement, or GL rows.
      await expect(
        c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query(
            'select public.receive_medication_batch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)',
            [
              bizId,
              'Amoxicillin 500mg',
              'AMOX-CLOSED-WP06',
              12,
              '2028-12-31',
              productId,
              locationId,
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
      const received = (
        await c2.commitAsRole('authenticated', pharmacistId, (c: any) =>
          c.query(
            'select public.receive_medication_batch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) as res',
            [
              bizId,
              'Amoxicillin 500mg',
              'AMOX-OPEN-WP06',
              5,
              '2028-12-31',
              productId,
              locationId,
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
      expect(received.product_id).toBe(productId);
      expect(received.location_id).toBe(locationId);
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

  it('rolls batch, movement, dispensation, prescription, retry key and journal back when COGS posting fails', async () => {
    const fixture = await createDispenseCase('closed-period', 50);
    const key = randomUUID();
    const notes = 'Synthetic closed-period dispense';
    const periodId = (await db.client.query(
      `insert into public.accounting_periods(business_id,name,period_start,period_end,is_closed)
       values($1,$2,current_date,current_date,false) returning id`,
      [bizId, `R13 dispense close ${randomUUID()}`],
    )).rows[0].id as string;
    // Seed an already-closed period covering today. Production closes periods
    // only after their end date; this synthetic fixture uses the same guarded
    // command marker so the posting RPC sees the exact closed-period state.
    await db.client.query('begin');
    try {
      await db.client.query("select set_config('ledgr.period_command',$1,true)", [periodId]);
      await db.client.query(
        'update public.accounting_periods set is_closed=true,closed_at=now(),closed_by=$2 where id=$1',
        [periodId, ownerId],
      );
      await db.client.query('commit');
    } catch (error) {
      await db.client.query('rollback');
      throw error;
    }
    await expect(db.commitAsRole('authenticated', pharmacistId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)', [
        bizId, fixture.itemId, fixture.batchId, 1, key, notes,
      ]),
    )).rejects.toThrow(/closed/i);
    await expectDispenseRolledBack(fixture, key, notes);
  });
});
