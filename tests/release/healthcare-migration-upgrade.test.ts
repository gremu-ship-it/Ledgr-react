/**
 * Synthetic historical-upgrade probe for the healthcare hardening migration
 * chain. Rows are inserted at the pre-hardening migration boundary, then the
 * normal ordered migration replay runs to completion in embedded PG.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDatabaseFixture } from './database.mjs';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const CLAIM_INVOICE_BACKFILL = '20270119000000_insurance_claim_invoice_sync.sql';
const HARDENING_START = '20270322000000_healthcare_clinical_lifecycle_hardening.sql';
let db: Db;
let backfillSeed: { businessId: string; visitId: string; invoiceId: string; claimId: string };
let seeded: {
  ownerId: string;
  businessId: string;
  branchId: string;
  locationId: string;
  branchlessPatientId: string;
  branchlessVisitId: string;
  assignedPatientId: string;
  assignedVisitId: string;
  consultationId: string;
  providerId: string;
  claimId: string;
  claimItemId: string;
  labOrderId: string;
  labItemId: string;
  specimenId: string;
  radiologyOrderId: string;
  radiologyItemId: string;
  batchId: string;
  serviceReviews: {
    genericBusinessId: string;
    genericOwnerId: string;
    mixedBusinessId: string;
    mixedOwnerId: string;
    reviewApproverId: string;
    genericMisclassifiedServiceId: string;
    genericNullServiceId: string;
    mixedMisclassifiedServiceId: string;
    mixedHealthcareServiceId: string;
    mixedNullServiceId: string;
    healthcareServiceId: string;
    healthcareNullServiceId: string;
  };
};

beforeAll(async () => {
  db = await createDatabaseFixture({
    beforeMigration: async ({ client, name }: { client: any; name: string }) => {
      if (name === CLAIM_INVOICE_BACKFILL) {
        const ownerId = randomUUID();
        await client.query('insert into auth.users(id,email) values($1,$2)', [ownerId, 'r13-claim-backfill-owner@example.invalid']);
        await client.query(
          "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
          [ownerId],
        );
        const businessId = (await client.query(
          "select public.create_business_with_owner('R13 Claim Backfill Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
        )).rows[0].id as string;
        const patientId = randomUUID();
        const visitId = randomUUID();
        const contactId = randomUUID();
        const providerId = randomUUID();
        const invoiceId = randomUUID();
        const claimId = randomUUID();
        await client.query(
          "insert into public.patients(id,business_id,mrn,first_name,last_name) values($1,$2,'BACKFILL-MRN','Historic','Patient')",
          [patientId, businessId],
        );
        await client.query(
          "insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,'BACKFILL-VISIT','outpatient','in_billing',current_date)",
          [visitId, businessId, patientId],
        );
        await client.query(
          "insert into public.contacts(id,business_id,name,contact_type,is_active,wht_exempt) values($1,$2,'Historic Payer Contact','customer',true,false)",
          [contactId, businessId],
        );
        await client.query(
          "insert into public.insurance_providers(id,business_id,name,payer_code,is_active) values($1,$2,'Historic Payer','BACKFILL-PAYER',true)",
          [providerId, businessId],
        );
        await client.query(
          "insert into public.invoices(id,business_id,contact_id,invoice_type,invoice_number,status,issue_date,due_date,currency,original_currency,exchange_rate,original_amount,functional_currency,functional_amount,subtotal,taxable_amount,discount_amount,discount_percent,vat_amount,wht_amount,total_amount,amount_paid,amount_due,created_by,visit_id,is_copay) values($1,$2,$3,'sales','BACKFILL-INV','sent',current_date,current_date,'MWK','MWK',1,100,'MWK',100,100,100,0,0,0,0,100,0,100,$4,$5,false)",
          [invoiceId, businessId, contactId, ownerId, visitId],
        );
        await client.query(
          "insert into public.insurance_claims(id,business_id,visit_id,patient_id,provider_id,claim_number,total_bill_amount,patient_copay_amount,insurer_claim_amount,status,created_at,updated_at) values($1,$2,$3,$4,$5,'BACKFILL-CLM',100,0,100,'submitted','2000-01-01','2000-01-01')",
          [claimId, businessId, visitId, patientId, providerId],
        );
        backfillSeed = { businessId, visitId, invoiceId, claimId };
        return;
      }
      if (name !== HARDENING_START) return;
      const ownerId = randomUUID();
      await client.query('insert into auth.users(id,email) values($1,$2)', [ownerId, 'r13-upgrade-owner@example.invalid']);
      await client.query(
        "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
        [ownerId],
      );
      const businessId = (await client.query(
        "select public.create_business_with_owner('R13 Historical Upgrade Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )).rows[0].id as string;
      await client.query(
        "update public.businesses set operating_models=ARRAY['HEALTHCARE']::text[] where id=$1",
        [businessId],
      );
      const branchId = (await client.query(
        "select id from public.branches where business_id=$1 and name='Main Branch' and is_active and deleted_at is null limit 1",
        [businessId],
      )).rows[0].id as string;
      await client.query('update public.inventory_locations set is_default=false where business_id=$1 and is_default=true', [businessId]);
      const locationId = (await client.query(
        "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'Main Dispensary',true,true) returning id",
        [businessId, branchId],
      )).rows[0].id as string;

      const branchlessPatientId = randomUUID();
      const branchlessVisitId = randomUUID();
      const assignedPatientId = randomUUID();
      const assignedVisitId = randomUUID();
      const consultationId = randomUUID();
      const providerId = randomUUID();
      const claimId = randomUUID();
      const claimItemId = randomUUID();
      const labOrderId = randomUUID();
      const labItemId = randomUUID();
      const specimenId = randomUUID();
      const radiologyOrderId = randomUUID();
      const radiologyItemId = randomUUID();
      const batchId = randomUUID();
      await client.query(
        "insert into public.patients(id,business_id,branch_id,mrn,first_name,last_name) values($1,$3,null,'HIST-BRANCHLESS','Legacy','Patient'),($2,$3,$4,'HIST-ASSIGNED','Assigned','Patient')",
        [branchlessPatientId, assignedPatientId, businessId, branchId],
      );
      await client.query(
        "insert into public.patient_visits(id,business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$3,null,$4,'HIST-VIS-BRANCHLESS','outpatient','in_lab',current_date),($2,$3,$5,$6,'HIST-VIS-ASSIGNED','outpatient','in_radiology',current_date)",
        [branchlessVisitId, assignedVisitId, businessId, branchlessPatientId, branchId, assignedPatientId],
      );
      await client.query(
        "insert into public.clinical_consultations(id,business_id,visit_id,patient_id,doctor_id,chief_complaint,diagnosis) values($1,$2,$3,$4,$5,'Historical symptom','Historical diagnosis')",
        [consultationId, businessId, branchlessVisitId, branchlessPatientId, ownerId],
      );
      await client.query(
        "insert into public.insurance_providers(id,business_id,name,payer_code,is_active) values($1,$2,'Historical Payer','HIST-PAYER',true)",
        [providerId, businessId],
      );
      await client.query(
        "insert into public.insurance_claims(id,business_id,branch_id,visit_id,patient_id,provider_id,claim_number,total_bill_amount,patient_copay_amount,insurer_claim_amount,status) values($1,$2,$3,$4,$5,$6,'HIST-CLAIM-001',80,20,60,'approved')",
        [claimId, businessId, branchId, assignedVisitId, assignedPatientId, providerId],
      );
      await client.query(
        "insert into public.insurance_claim_items(id,business_id,claim_id,service_category,item_description,gross_amount,patient_share,insurer_share,status) values($1,$2,$3,'consultation','Historical consultation',80,20,60,'approved')",
        [claimItemId, businessId, claimId],
      );
      await client.query(
        "insert into public.lab_orders(id,business_id,branch_id,visit_id,patient_id,doctor_id,status) values($1,$2,null,$3,$4,$5,'ordered')",
        [labOrderId, businessId, branchlessVisitId, branchlessPatientId, ownerId],
      );
      await client.query(
        "insert into public.lab_order_items(id,business_id,lab_order_id,test_name,test_code,unit_price,result_status) values($1,$2,$3,'Legacy CBC','HIST-CBC',100,'pending')",
        [labItemId, businessId, labOrderId],
      );
      await client.query(
        "insert into public.lab_specimens(id,business_id,branch_id,lab_order_id,specimen_barcode,specimen_type,status,collected_at,collected_by) values($1,$2,null,$3,'HIST-SPECIMEN','blood','collected',now(),$4)",
        [specimenId, businessId, labOrderId, ownerId],
      );
      await client.query('update public.lab_order_items set specimen_id=$1 where id=$2', [specimenId, labItemId]);
      await client.query(
        "insert into public.radiology_orders(id,business_id,branch_id,visit_id,patient_id,doctor_id,order_number,status,urgency,clinical_indication) values($1,$2,$3,$4,$5,$6,'HIST-RAD-001','ordered','routine','Historical imaging')",
        [radiologyOrderId, businessId, branchId, assignedVisitId, assignedPatientId, ownerId],
      );
      await client.query(
        "insert into public.radiology_order_items(id,radiology_order_id,business_id,modality,procedure_name,status) values($1,$2,$3,'xray','Historical chest x-ray','pending')",
        [radiologyItemId, radiologyOrderId, businessId],
      );
      // This lot predates location_id. A branch default exists, but does not
      // prove where the historical medication was physically held.
      await client.query(
        "insert into public.medication_batches(id,business_id,branch_id,medication_name,batch_number,quantity_received,quantity_on_hand,unit_cost,expiry_date,received_date) values($1,$2,$3,'Legacy Amoxicillin','HIST-BATCH-001',12,7,42,'2028-12-31',current_date)",
        [batchId, businessId, branchId],
      );
      const genericOwnerId = randomUUID();
      const mixedOwnerId = randomUUID();
      const reviewApproverId = randomUUID();
      await client.query(
        'insert into auth.users(id,email) values($1,$2),($3,$4),($5,$6)',
        [
          genericOwnerId, 'r13-generic-service-owner@example.invalid',
          mixedOwnerId, 'r13-mixed-service-owner@example.invalid',
          reviewApproverId, 'r13-service-review-approver@example.invalid',
        ],
      );
      const createReviewBusiness = async (reviewOwnerId: string, name: string) => {
        await client.query(
          "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
          [reviewOwnerId],
        );
        return (await client.query(
          "select public.create_business_with_owner($1,$1,null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
          [name],
        )).rows[0].id as string;
      };
      const genericBusinessId = await createReviewBusiness(genericOwnerId, 'R13 Generic Services');
      const mixedBusinessId = await createReviewBusiness(mixedOwnerId, 'R13 Mixed Vertical Services');
      await client.query("update public.businesses set operating_models=ARRAY['RETAIL']::text[] where id=$1", [genericBusinessId]);
      await client.query("update public.businesses set operating_models=ARRAY['RETAIL','HEALTHCARE']::text[] where id=$1", [mixedBusinessId]);
      await client.query(
        "insert into public.business_users(business_id,user_id,role,is_active) values($1,$3,'admin',true),($2,$3,'admin',true)",
        [genericBusinessId, mixedBusinessId, reviewApproverId],
      );
      const insertService = async (serviceBusinessId: string, name: string, sku: string, itemType: string | null) =>
        (await client.query(
          `insert into public.products(
             business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,
             purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,
             purchase_tax_code,is_active
           ) values($1,$2,$3,'service','service','MWK',0,0,0,$4,false,false,'none','none',true)
           returning id`,
          [serviceBusinessId, name, sku, itemType],
        )).rows[0].id as string;
      const genericMisclassifiedServiceId = await insertService(genericBusinessId, 'Generic Backfill Misclassification', 'R13-GEN-MISCLASS', 'service');
      const genericNullServiceId = await insertService(genericBusinessId, 'Generic Null Service', 'R13-GEN-NULL', null);
      const mixedMisclassifiedServiceId = await insertService(mixedBusinessId, 'Mixed Business Generic Service', 'R13-MIX-MISCLASS', 'service');
      const mixedHealthcareServiceId = await insertService(mixedBusinessId, 'Mixed Business Healthcare Service', 'R13-MIX-HC', 'service');
      const mixedNullServiceId = await insertService(mixedBusinessId, 'Mixed Business Null Service', 'R13-MIX-NULL', null);
      const healthcareServiceId = await insertService(businessId, 'Healthcare Service', 'R13-HC-SERVICE', 'service');
      const healthcareNullServiceId = await insertService(businessId, 'Healthcare Null Service', 'R13-HC-NULL', null);
      await client.query(
        "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
        [ownerId],
      );
      seeded = {
        ownerId, businessId, branchId, locationId, branchlessPatientId, branchlessVisitId,
        assignedPatientId, assignedVisitId, consultationId, providerId, claimId, claimItemId,
        labOrderId, labItemId, specimenId, radiologyOrderId, radiologyItemId, batchId,
        serviceReviews: {
          genericBusinessId, genericOwnerId, mixedBusinessId, mixedOwnerId, reviewApproverId,
          genericMisclassifiedServiceId, genericNullServiceId, mixedMisclassifiedServiceId,
          mixedHealthcareServiceId, mixedNullServiceId, healthcareServiceId, healthcareNullServiceId,
        },
      };
    },
  });
}, 600000);

afterAll(async () => { await db?.cleanup(); });

describe('healthcare hardening migration replay with synthetic historical rows', () => {
  it('exercises the pre-existing 20270119 NULL-claim-invoice backfill only on eligible synthetic history', async () => {
    const claim = (await db.client.query(
      'select ic.invoice_id,ic.updated_at,ic.status,pv.invoice_id as visit_invoice_id from public.insurance_claims ic join public.patient_visits pv on pv.id=ic.visit_id where ic.id=$1',
      [backfillSeed.claimId],
    )).rows[0];
    expect(claim.invoice_id).toBe(backfillSeed.invoiceId);
    expect(claim.visit_invoice_id).toBeNull();
    expect(claim.status).toBe('submitted');
    expect(new Date(claim.updated_at).getTime()).toBeGreaterThan(new Date('2000-01-01T00:00:00Z').getTime());
  });

  it('preserves historical branch assignment, visit identity, diagnostic data and retained children', async () => {
    const patientRows = (await db.client.query(
      'select id,branch_id,mrn from public.patients where id=any($1::uuid[]) order by mrn',
      [[seeded.branchlessPatientId, seeded.assignedPatientId]],
    )).rows;
    expect(patientRows).toEqual([
      { id: seeded.assignedPatientId, branch_id: seeded.branchId, mrn: 'HIST-ASSIGNED' },
      { id: seeded.branchlessPatientId, branch_id: null, mrn: 'HIST-BRANCHLESS' },
    ]);
    const visits = (await db.client.query(
      'select id,branch_id,patient_id,visit_number,stage from public.patient_visits where id=any($1::uuid[]) order by visit_number',
      [[seeded.branchlessVisitId, seeded.assignedVisitId]],
    )).rows;
    expect(visits).toEqual([
      { id: seeded.assignedVisitId, branch_id: seeded.branchId, patient_id: seeded.assignedPatientId, visit_number: 'HIST-VIS-ASSIGNED', stage: 'in_radiology' },
      { id: seeded.branchlessVisitId, branch_id: null, patient_id: seeded.branchlessPatientId, visit_number: 'HIST-VIS-BRANCHLESS', stage: 'in_lab' },
    ]);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.clinical_consultations where id=$1 and visit_id=$2',
      [seeded.consultationId, seeded.branchlessVisitId],
    )).rows[0].count)).toBe(1);
    expect((await db.client.query(
      'select ic.status,ic.settled_amount,ic.settlement_request_hash,ici.item_description,ici.gross_amount from public.insurance_claims ic join public.insurance_claim_items ici on ici.claim_id=ic.id where ic.id=$1 and ici.id=$2',
      [seeded.claimId, seeded.claimItemId],
    )).rows[0]).toMatchObject({
      status: 'approved', settled_amount: '0.00', settlement_request_hash: null,
      item_description: 'Historical consultation', gross_amount: '80.00',
    });
    const claimWrite = await db.asRole('authenticated', seeded.ownerId,
      "update public.insurance_claims set status='settled' where id=$1 returning id", [seeded.claimId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(claimWrite.code === '42501' || claimWrite.rowCount === 0).toBe(true);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.lab_orders lo join public.lab_order_items li on li.lab_order_id=lo.id join public.lab_specimens ls on ls.lab_order_id=lo.id where lo.id=$1 and li.id=$2 and ls.id=$3 and li.specimen_id=ls.id',
      [seeded.labOrderId, seeded.labItemId, seeded.specimenId],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.radiology_orders ro join public.radiology_order_items ri on ri.radiology_order_id=ro.id where ro.id=$1 and ri.id=$2 and ro.visit_id=$3',
      [seeded.radiologyOrderId, seeded.radiologyItemId, seeded.assignedVisitId],
    )).rows[0].count)).toBe(1);
  });

  it('preserves NULL legacy locations, fails dispensing until authorized reconciliation, then dispenses from the explicit location', async () => {
    const batch = (await db.client.query(
      'select branch_id,location_id,quantity_received,quantity_on_hand,unit_cost from public.medication_batches where id=$1',
      [seeded.batchId],
    )).rows[0];
    expect(batch).toEqual({
      branch_id: seeded.branchId, location_id: null,
      quantity_received: '12.00', quantity_on_hand: '7.00', unit_cost: '42.00',
    });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.inventory_locations where id=$1 and business_id=$2 and branch_id=$3 and is_default and is_active',
      [seeded.locationId, seeded.businessId, seeded.branchId],
    )).rows[0].count)).toBe(1);

    // An unrelated write by a trusted fixture role must not infer the default
    // branch location, and a normal stock adjustment remains blocked.
    await db.client.query('update public.medication_batches set updated_at=now() where id=$1', [seeded.batchId]);
    await expect(db.commitAsRole('authenticated', seeded.ownerId,
      'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6)',
      [seeded.businessId, seeded.batchId, 1, 'Historical location preflight', new Date().toISOString().slice(0, 10), randomUUID()],
    )).rejects.toMatchObject({ code: '23514' });
    expect((await db.client.query(
      'select location_id,quantity_on_hand from public.medication_batches where id=$1', [seeded.batchId],
    )).rows[0]).toEqual({ location_id: null, quantity_on_hand: '7.00' });

    // Build the synthetic prescription around a real business product. A
    // branch default exists, but dispensing must not treat it as lot custody.
    const productId = (await db.client.query(
      `insert into public.products(
         business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,
         purchase_price,healthcare_item_type,is_dispensable,track_inventory,sales_tax_code,
         purchase_tax_code,is_active
       ) values($1,'Legacy Amoxicillin','R13-LEGACY-AMOX','product','pack','MWK',65,42,42,
                'drug',true,true,'none','none',true) returning id`,
      [seeded.businessId],
    )).rows[0].id as string;
    const dispensePatientId = randomUUID();
    const dispenseVisitId = randomUUID();
    const dispensePrescriptionId = randomUUID();
    const dispenseItemId = randomUUID();
    await db.client.query(
      'insert into public.patients(id,business_id,branch_id,mrn,first_name,last_name) values($1,$2,$3,$4,\'Legacy\',\'Dispense Patient\')',
      [dispensePatientId, seeded.businessId, seeded.branchId, `R13-${randomUUID().slice(0,8)}`],
    );
    await db.client.query(
      "insert into public.patient_visits(id,business_id,branch_id,patient_id,visit_number,stage) values($1,$2,$3,$4,$5,'at_pharmacy')",
      [dispenseVisitId, seeded.businessId, seeded.branchId, dispensePatientId, `R13-${randomUUID().slice(0,8)}`],
    );
    await db.client.query(
      "insert into public.prescriptions(id,business_id,branch_id,visit_id,patient_id,doctor_id,status) values($1,$2,$3,$4,$5,$6,'pending')",
      [dispensePrescriptionId, seeded.businessId, seeded.branchId, dispenseVisitId, dispensePatientId, seeded.ownerId],
    );
    await db.client.query(
      `insert into public.prescription_items(
         id,prescription_id,product_id,medication_name,dosage,frequency,duration_days,
         quantity,unit_price,quantity_dispensed,is_dispensed
       ) values($1,$2,$3,'Legacy Amoxicillin','500mg','OD',1,1,65,0,false)`,
      [dispenseItemId, dispensePrescriptionId, productId],
    );
    await expect(db.commitAsRole('authenticated', seeded.ownerId,
      'select public.dispense_prescription_item($1,$2,$3,$4,$5,$6)',
      [seeded.businessId, dispenseItemId, seeded.batchId, 1, randomUUID(), 'Must not infer lot location'],
    )).rejects.toMatchObject({ code: '23514' });
    expect((await db.client.query(
      'select location_id,quantity_on_hand from public.medication_batches where id=$1', [seeded.batchId],
    )).rows[0]).toEqual({ location_id: null, quantity_on_hand: '7.00' });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.dispensation_records where prescription_item_id=$1',
      [dispenseItemId],
    )).rows[0].count)).toBe(0);

    const otherBranchId = (await db.client.query(
      "insert into public.branches(business_id,name,code,is_active) values($1,'Other clinic branch','R13-OTHER',true) returning id",
      [seeded.businessId],
    )).rows[0].id as string;
    const wrongBranchLocationId = (await db.client.query(
      "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'Wrong branch store',false,true) returning id",
      [seeded.businessId, otherBranchId],
    )).rows[0].id as string;
    const outsiderId = randomUUID();
    await db.client.query('insert into auth.users(id,email) values($1,$2)', [outsiderId, 'r13-no-pharmacy-access@example.invalid']);
    const reconciliationKey = randomUUID();
    const reconcileArgs = [seeded.businessId, seeded.batchId, seeded.locationId, 'Physical count confirmed at named store', reconciliationKey];
    await expect(db.commitAsRole('authenticated', outsiderId, (c: any) =>
      c.query('select public.reconcile_legacy_medication_batch_location($1,$2,$3,$4,$5)', reconcileArgs),
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.commitAsRole('authenticated', seeded.ownerId, (c: any) =>
      c.query('select public.reconcile_legacy_medication_batch_location($1,$2,$3,$4,$5)', [
        seeded.businessId, seeded.batchId, wrongBranchLocationId, 'Physical count confirmed at wrong branch', randomUUID(),
      ]),
    )).rejects.toMatchObject({ code: '23503' });
    const directLocationWrite = await db.commitAsRole('authenticated', seeded.ownerId,
      'update public.medication_batches set location_id=$2 where id=$1 returning id',
      [seeded.batchId, seeded.locationId],
    ).then((result: any) => ({ rowCount: result.rowCount, error: null }),
      (error: any) => ({ rowCount: null, error }));
    expect(directLocationWrite.rowCount === 0 || directLocationWrite.error?.code === '42501').toBe(true);
    expect((await db.client.query(
      'select location_id from public.medication_batches where id=$1', [seeded.batchId],
    )).rows[0].location_id).toBeNull();

    const reconciled = await db.commitAsRole('authenticated', seeded.ownerId, (c: any) =>
      c.query('select public.reconcile_legacy_medication_batch_location($1,$2,$3,$4,$5) as result', reconcileArgs),
    );
    expect(reconciled.rows[0].result).toMatchObject({
      batch_id: seeded.batchId, location_id: seeded.locationId, idempotent: false,
    });
    const replay = await db.commitAsRole('authenticated', seeded.ownerId, (c: any) =>
      c.query('select public.reconcile_legacy_medication_batch_location($1,$2,$3,$4,$5) as result', reconcileArgs),
    );
    expect(replay.rows[0].result).toMatchObject({ batch_id: seeded.batchId, idempotent: true });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.healthcare_medication_batch_location_reconciliations where business_id=$1 and batch_id=$2 and client_key=$3 and reconciled_by=$4 and reason=$5',
      [seeded.businessId, seeded.batchId, reconciliationKey, seeded.ownerId, reconcileArgs[3]],
    )).rows[0].count)).toBe(1);
    await expect(db.client.query(
      'update public.medication_batches set location_id=null where id=$1', [seeded.batchId],
    )).rejects.toMatchObject({ code: '42501' });

    const assignedAdjustment = await db.commitAsRole('authenticated', seeded.ownerId,
      'select public.adjust_medication_batch_stock($1,$2,$3,$4,$5,$6) as result',
      [seeded.businessId, seeded.batchId, 1, 'Reviewed legacy location', new Date().toISOString().slice(0, 10), randomUUID()],
    );
    expect(assignedAdjustment.rows[0].result.location_id).toBe(seeded.locationId);
    expect(Number(assignedAdjustment.rows[0].result.quantity_after)).toBe(8);
    await db.client.query('update public.medication_batches set product_id=$2 where id=$1', [seeded.batchId, productId]);
    await db.client.query(
      'insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values($1,$2,$3,8,0,42)',
      [seeded.businessId, productId, seeded.locationId],
    );
    const dispensed = await db.commitAsRole('authenticated', seeded.ownerId, (c: any) =>
      c.query('select public.dispense_prescription_item($1,$2,$3,$4,$5,$6) as result', [
        seeded.businessId, dispenseItemId, seeded.batchId, 1, randomUUID(), 'Dispense after explicit lot reconciliation',
      ]),
    );
    expect(dispensed.rows[0].result).toMatchObject({
      batchId: seeded.batchId, productId, cogsAmount: 42, batchQuantityRemaining: 7,
    });
    expect(dispensed.rows[0].result.journalEntryId).toBeTruthy();
    expect((await db.client.query(
      'select location_id,quantity_on_hand from public.medication_batches where id=$1', [seeded.batchId],
    )).rows[0]).toEqual({ location_id: seeded.locationId, quantity_on_hand: '7.00' });
    expect(Number((await db.client.query(
      'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
      [seeded.businessId, productId, seeded.locationId],
    )).rows[0].quantity_on_hand)).toBe(7);
    expect(Number((await db.client.query(
      "select count(*)::int as count from public.stock_movements where business_id=$1 and source_type='dispensation' and source_id::text=$2 and location_id=$3",
      [seeded.businessId, dispensed.rows[0].result.dispensationId, seeded.locationId],
    )).rows[0].count)).toBe(1);
  });

  it('replays cascade-to-restrict upgrades without deleting historical patient, visit or diagnostic rows', async () => {
    const fkRows = (await db.client.query(`
      select conrelid::regclass::text as table_name, confrelid::regclass::text as parent,
             confdeltype, pg_get_constraintdef(oid) as definition
        from pg_constraint
       where contype='f'
         and conrelid in ('public.patient_visits'::regclass,'public.lab_orders'::regclass,
                          'public.radiology_orders'::regclass,'public.radiology_order_items'::regclass)
         and confrelid in ('public.patients'::regclass,'public.patient_visits'::regclass,
                           'public.lab_orders'::regclass,'public.radiology_orders'::regclass)
    `)).rows;
    expect(fkRows.length).toBeGreaterThanOrEqual(6);
    expect(fkRows.every((row: any) => row.confdeltype === 'r')).toBe(true);
    await expect(db.client.query('delete from public.patients where id=$1', [seeded.branchlessPatientId]))
      .rejects.toMatchObject({ code: '42501' });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.lab_orders where visit_id=$1', [seeded.branchlessVisitId],
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.radiology_order_items where radiology_order_id=$1', [seeded.radiologyOrderId],
    )).rows[0].count)).toBe(1);
  });

  it('leaves generic, NULL and healthcare service classifications untouched until an explicit second-person-approved mapping is applied', async () => {
    const fixture = seeded.serviceReviews;
    const rows = (await db.client.query(
      'select id,product_type,healthcare_item_type from public.products where id=any($1::uuid[]) order by id',
      [[
        fixture.genericMisclassifiedServiceId, fixture.genericNullServiceId,
        fixture.mixedMisclassifiedServiceId, fixture.mixedHealthcareServiceId,
        fixture.mixedNullServiceId, fixture.healthcareServiceId, fixture.healthcareNullServiceId,
      ]],
    )).rows;
    expect(rows).toHaveLength(7);
    expect(rows.every((row: any) => row.product_type === 'service')).toBe(true);
    expect(rows.find((row: any) => row.id === fixture.genericMisclassifiedServiceId).healthcare_item_type).toBe('service');
    expect(rows.find((row: any) => row.id === fixture.genericNullServiceId).healthcare_item_type).toBeNull();
    expect(rows.find((row: any) => row.id === fixture.mixedMisclassifiedServiceId).healthcare_item_type).toBe('service');
    expect(rows.find((row: any) => row.id === fixture.mixedHealthcareServiceId).healthcare_item_type).toBe('service');
    expect(rows.find((row: any) => row.id === fixture.mixedNullServiceId).healthcare_item_type).toBeNull();
    expect(rows.find((row: any) => row.id === fixture.healthcareServiceId).healthcare_item_type).toBe('service');
    expect(rows.find((row: any) => row.id === fixture.healthcareNullServiceId).healthcare_item_type).toBeNull();
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.healthcare_service_classification_reviews',
    )).rows[0].count)).toBe(0);

    await expect(db.commitAsRole('authenticated', fixture.genericOwnerId, (c: any) =>
      c.query('select public.request_healthcare_service_classification_review($1,$2,$3,$4)', [
        fixture.genericBusinessId, fixture.genericNullServiceId, 'service', 'Generic business must not infer healthcare',
      ]),
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.commitAsRole('authenticated', fixture.genericOwnerId, (c: any) =>
      c.query('select public.request_healthcare_service_classification_review($1,$2,$3,$4)', [
        fixture.genericBusinessId, fixture.genericNullServiceId, null, 'Already NULL and no mapping needed',
      ]),
    )).rejects.toMatchObject({ code: '22023' });

    const requestReview = async (businessId: string, actorId: string, productId: string, rationale: string) =>
      (await db.commitAsRole('authenticated', actorId, (c: any) =>
        c.query('select public.request_healthcare_service_classification_review($1,$2,$3,$4) as id', [
          businessId, productId, null, rationale,
        ]),
      )).rows[0].id as string;
    const genericReviewId = await requestReview(
      fixture.genericBusinessId, fixture.genericOwnerId, fixture.genericMisclassifiedServiceId,
      'Reviewed as non-healthcare generic service',
    );
    const mixedReviewId = await requestReview(
      fixture.mixedBusinessId, fixture.mixedOwnerId, fixture.mixedMisclassifiedServiceId,
      'Reviewed individual mixed-vertical product as generic',
    );
    await expect(db.commitAsRole('authenticated', fixture.genericOwnerId, (c: any) =>
      c.query('select public.approve_healthcare_service_classification_review($1,$2)', [
        genericReviewId, 'R13-approval-self-check',
      ]),
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.commitAsRole('authenticated', fixture.genericOwnerId, (c: any) =>
      c.query('select public.apply_healthcare_service_classification_review($1)', [genericReviewId]),
    )).rejects.toMatchObject({ code: '42501' });

    for (const reviewId of [genericReviewId, mixedReviewId]) {
      const businessId = reviewId === genericReviewId ? fixture.genericBusinessId : fixture.mixedBusinessId;
      const approver = await db.commitAsRole('authenticated', fixture.reviewApproverId, (c: any) =>
        c.query('select public.approve_healthcare_service_classification_review($1,$2) as result', [
          reviewId, `R13-approved-map-${reviewId}`,
        ]),
      );
      expect(approver.rows[0].result).toMatchObject({ id: reviewId, approved: true, idempotent: false });
      const applied = await db.commitAsRole('authenticated', businessId === fixture.genericBusinessId
        ? fixture.genericOwnerId : fixture.mixedOwnerId, (c: any) =>
        c.query('select public.apply_healthcare_service_classification_review($1) as result', [reviewId]),
      );
      expect(applied.rows[0].result).toMatchObject({
        id: reviewId, applied: true, healthcare_item_type: null, idempotent: false,
      });
      const replay = await db.commitAsRole('authenticated', fixture.reviewApproverId, (c: any) =>
        c.query('select public.apply_healthcare_service_classification_review($1) as result', [reviewId]),
      );
      expect(replay.rows[0].result.idempotent).toBe(true);
    }

    const finalRows = (await db.client.query(
      'select id,product_type,healthcare_item_type,name,is_active from public.products where id=any($1::uuid[])',
      [[
        fixture.genericMisclassifiedServiceId, fixture.genericNullServiceId,
        fixture.mixedMisclassifiedServiceId, fixture.mixedHealthcareServiceId,
        fixture.mixedNullServiceId, fixture.healthcareServiceId, fixture.healthcareNullServiceId,
      ]],
    )).rows;
    expect(finalRows.every((row: any) => row.product_type === 'service' && row.is_active)).toBe(true);
    expect(finalRows.find((row: any) => row.id === fixture.genericMisclassifiedServiceId).healthcare_item_type).toBeNull();
    expect(finalRows.find((row: any) => row.id === fixture.mixedMisclassifiedServiceId).healthcare_item_type).toBeNull();
    expect(finalRows.find((row: any) => row.id === fixture.mixedHealthcareServiceId).healthcare_item_type).toBe('service');
    expect(finalRows.find((row: any) => row.id === fixture.genericNullServiceId).healthcare_item_type).toBeNull();
    expect(finalRows.find((row: any) => row.id === fixture.mixedNullServiceId).healthcare_item_type).toBeNull();
    expect(finalRows.find((row: any) => row.id === fixture.healthcareServiceId).healthcare_item_type).toBe('service');
    expect(finalRows.find((row: any) => row.id === fixture.healthcareNullServiceId).healthcare_item_type).toBeNull();
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.healthcare_service_classification_reviews where applied_at is not null and approved_at is not null and applied_by is not null',
    )).rows[0].count)).toBe(2);
  });
});
