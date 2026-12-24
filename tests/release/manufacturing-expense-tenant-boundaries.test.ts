import { afterAll, beforeAll, describe, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDatabaseFixture } from './database.mjs';
import { evidenceSuite } from './evidence';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const test = evidenceSuite('manufacturing-expense-tenant-boundaries');
const migration = 'supabase/migrations/20270327000000_manufacturing_expense_tenant_boundaries.sql';
const layer = 'Isolated PostgreSQL 17 full migration replay; synthetic tenant identities/products/expense rows; authenticated-owner probes; no customer data.';
const meta = (id: string, expected: string) => ({
  id, expected, source: migration, remediation: 'Phase 5B-1c', layer,
});

type TenantFixture = {
  ownerA: string;
  ownerB: string;
  outsider: string;
  businessA: string;
  businessB: string;
  outputA: string;
  componentA: string;
  foreignProduct: string;
  expenseProductA: string;
  expenseAccountA: string;
};

let db: Db;
let fixture: TenantFixture;
let today: string;
let legacyBoundarySeed: {
  ownerA: string;
  businessA: string;
  businessB: string;
  foreignProductB: string;
  bomId: string;
  expenseId: string;
  expenseLineId: string;
};

const createBusiness = async (ownerId: string, name: string) => {
  await db.client.query(
    "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
    [ownerId],
  );
  return (await db.client.query(
    "select public.create_business_with_owner($1,$1,null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    [name],
  )).rows[0].id as string;
};

const insertProduct = async (businessId: string, name: string, sku: string) =>
  (await db.client.query(
    `insert into public.products(
       business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,
       purchase_price,track_inventory,sales_tax_code,purchase_tax_code
     ) values($1,$2,$3,'product','unit','MWK',100,25,25,false,'none','none') returning id`,
    [businessId, name, sku],
  )).rows[0].id as string;

const quickExpensePayload = (
  businessId: string,
  productId: string | null,
  accountId: string,
  clientKey: string,
  label: string,
) => ({
  business_id: businessId,
  client_key: clientKey,
  expense: {
    expense_type: 'receipt',
    status: 'paid',
    expense_date: today,
    currency: 'MWK',
    original_currency: 'MWK',
    exchange_rate: 1,
    original_amount: 25,
    functional_currency: 'MWK',
    functional_amount: 25,
    rate_date: today,
    rate_is_stale: false,
    subtotal: 25,
    vat_amount: 0,
    wht_amount: 0,
    total_amount: 25,
    amount_paid: 25,
    discount_amount: 0,
  },
  lines: [{
    line_number: 1,
    description: label,
    quantity: 1,
    unit_price: 25,
    tax_code: 'none',
    tax_rate: 0,
    tax_amount: 0,
    line_total: 25,
    product_id: productId,
    account_id: accountId,
  }],
  allocations: [{ amount: 25, account_id: accountId, description: label }],
  vat_amount: 0,
  stock_lines: [],
});

beforeAll(async () => {
  db = await createDatabaseFixture({
    beforeMigration: async ({ client, name }: { client: any; name: string }) => {
      if (name !== '20270327000000_manufacturing_expense_tenant_boundaries.sql') return;
      const legacyOwnerA = randomUUID();
      const legacyOwnerB = randomUUID();
      await client.query(
        'insert into auth.users(id,email) values($1,$2),($3,$4)',
        [legacyOwnerA, 'r13-legacy-ref-owner-a@example.invalid', legacyOwnerB, 'r13-legacy-ref-owner-b@example.invalid'],
      );
      const createLegacyBusiness = async (ownerId: string, name: string) => {
        await client.query(
          "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
          [ownerId],
        );
        return (await client.query(
          "select public.create_business_with_owner($1,$1,null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
          [name],
        )).rows[0].id as string;
      };
      const legacyBusinessA = await createLegacyBusiness(legacyOwnerA, 'R13 Historical tenant A');
      const legacyBusinessB = await createLegacyBusiness(legacyOwnerB, 'R13 Historical tenant B');
      const foreignProductB = (await client.query(
        `insert into public.products(
           business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,
           purchase_price,track_inventory,sales_tax_code,purchase_tax_code
         ) values($1,'Historical foreign product','R13-HIST-FOREIGN','product','unit','MWK',100,25,25,false,'none','none') returning id`,
        [legacyBusinessB],
      )).rows[0].id as string;
      // Intentional privileged seed immediately before the tenant-boundary
      // migration: this synthetic historical BOM has a cross-tenant output and
      // must predate the NOT VALID constraint so the test can prove legacy rows
      // stay observable. It is not a legitimate fixture; post-migration BOMs
      // are created through save_bom_version and manufacturing_bom_activate.
      const bomId = (await client.query(
        `insert into public.manufacturing_boms(business_id,product_id,version,status,created_by)
         values($1,$2,1,'draft',$3) returning id`,
        [legacyBusinessA, foreignProductB, legacyOwnerA],
      )).rows[0].id as string;
      const expenseId = (await client.query(
        `insert into public.expenses(
           business_id,expense_number,expense_type,status,expense_date,currency,exchange_rate,
           amount_paid,rate_is_stale,subtotal,discount_amount,discount_percent,total_amount,
           vat_amount,wht_amount
         ) values($1,'R13-HIST-EXP','receipt','paid',current_date,'MWK',1,25,false,25,0,0,25,0,0)
         returning id`,
        [legacyBusinessA],
      )).rows[0].id as string;
      const expenseLineId = (await client.query(
        `insert into public.expense_lines(
           business_id,expense_id,line_number,description,quantity,unit_price,tax_code,
           tax_rate,tax_amount,line_total,product_id,account_id
         ) values($1,$2,1,'Historical cross-tenant line',1,25,'none',0,0,25,$3,null) returning id`,
        [legacyBusinessA, expenseId, foreignProductB],
      )).rows[0].id as string;
      legacyBoundarySeed = {
        ownerA: legacyOwnerA,
        businessA: legacyBusinessA,
        businessB: legacyBusinessB,
        foreignProductB,
        bomId,
        expenseId,
        expenseLineId,
      };
    },
  });
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const outsider = randomUUID();
  await db.client.query(
    'insert into auth.users(id,email) values($1,$2),($3,$4),($5,$6)',
    [
      ownerA, 'r13-tenant-owner-a@example.invalid',
      ownerB, 'r13-tenant-owner-b@example.invalid',
      outsider, 'r13-tenant-outsider@example.invalid',
    ],
  );
  const businessA = await createBusiness(ownerA, 'R13 Tenant A Manufacturing');
  const businessB = await createBusiness(ownerB, 'R13 Tenant B Manufacturing');
  await db.client.query(
    `update public.businesses
        set plan_tier='enterprise',plan_expires_at=current_date+interval '365 days',
            operating_models=ARRAY['MANUFACTURING']::text[]
      where id=any($1::uuid[])`,
    [[businessA, businessB]],
  );
  const outputA = await insertProduct(businessA, 'A BOM output', 'R13-BOM-OUT-A');
  const componentA = await insertProduct(businessA, 'A BOM component', 'R13-BOM-COMP-A');
  const foreignProduct = await insertProduct(businessB, 'B foreign product', 'R13-BOM-FOREIGN-B');
  const expenseProductA = await insertProduct(businessA, 'A expense product', 'R13-EXP-PROD-A');
  const expenseAccountA = (await db.client.query(
    "select id from public.accounts where business_id=$1 and code='6110' and is_active and not is_group and deleted_at is null limit 1",
    [businessA],
  )).rows[0]?.id as string | undefined;
  if (!expenseAccountA) throw new Error('Synthetic businesses did not receive the required standard expense account.');
  today = (await db.client.query('select current_date::text as today')).rows[0].today as string;
  fixture = {
    ownerA, ownerB, outsider, businessA, businessB, outputA, componentA,
    foreignProduct, expenseProductA, expenseAccountA,
  };
  await db.client.query(
    "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role','service_role',false)",
    [ownerA],
  );
}, 600000);

afterAll(async () => { await db?.cleanup(); });

describe('manufacturing BOM and expense product tenant boundaries', () => {
  test(meta('MFG.TENANT-BOUNDARY.HISTORICAL-ROWS',
    'Historical cross-tenant BOM and expense references remain observable for preflight and are not silently rewritten or validated during migration replay.'), async () => {
    const bom = (await db.client.query(
      `select b.business_id,p.business_id as product_business_id,b.product_id
         from public.manufacturing_boms b join public.products p on p.id=b.product_id where b.id=$1`,
      [legacyBoundarySeed.bomId],
    )).rows[0];
    expect(bom).toEqual({
      business_id: legacyBoundarySeed.businessA,
      product_business_id: legacyBoundarySeed.businessB,
      product_id: legacyBoundarySeed.foreignProductB,
    });
    const expenseLine = (await db.client.query(
      `select l.business_id,p.business_id as product_business_id,l.product_id
         from public.expense_lines l join public.products p on p.id=l.product_id where l.id=$1`,
      [legacyBoundarySeed.expenseLineId],
    )).rows[0];
    expect(expenseLine).toEqual({
      business_id: legacyBoundarySeed.businessA,
      product_business_id: legacyBoundarySeed.businessB,
      product_id: legacyBoundarySeed.foreignProductB,
    });
    const constraints = (await db.client.query(
      `select conname,convalidated from pg_constraint
        where conname=any($1::text[]) order by conname`,
      [['manufacturing_boms_product_business_fkey','expense_lines_product_business_fkey']],
    )).rows;
    expect(constraints).toEqual([
      { conname: 'expense_lines_product_business_fkey', convalidated: false },
      { conname: 'manufacturing_boms_product_business_fkey', convalidated: false },
    ]);
    expect(Number((await db.client.query(
      `select count(*)::int as count from public.manufacturing_boms b
        join public.products p on p.id=b.product_id
       where b.business_id<>p.business_id`,
    )).rows[0].count)).toBe(1);
    expect(Number((await db.client.query(
      `select count(*)::int as count from public.expense_lines l
        join public.products p on p.id=l.product_id
       where l.business_id<>p.business_id`,
    )).rows[0].count)).toBe(1);
  });

  test(meta('MFG.BOM.DIRECT-WRITE-REFUSED',
    'Legitimate BOM creation uses save_bom_version and activation; direct authenticated table writes are refused, cross-tenant product references fail, and referenced products cannot move between tenants.'), async () => {
    const components = [{
      component_product_id: fixture.componentA,
      component_bom_id: null,
      quantity: 2,
      unit_of_measure: 'unit',
      scrap_pct: 0,
      notes: 'Synthetic same-business material',
    }];
    const saved = await db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_bom_version($1,$2,$3,$4,$5::jsonb) as id', [
        fixture.businessA, null, fixture.outputA, 'Authorized draft', JSON.stringify(components),
      ]),
    );
    const bomId = saved.rows[0].id as string;

    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query(
        `insert into public.manufacturing_boms(business_id,product_id,version,status,created_by)
         values($1,$2,1,'draft',$3)`,
        [fixture.businessA, fixture.outputA, fixture.ownerA],
      ),
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('update public.manufacturing_boms set status=\'active\' where id=$1', [bomId]),
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('update public.manufacturing_bom_lines set quantity=99 where bom_id=$1', [bomId]),
    )).rejects.toMatchObject({ code: '42501' });

    await expect(db.commitAsRole('authenticated', fixture.outsider, (c: any) =>
      c.query('select public.save_bom_version($1,$2,$3,$4,$5::jsonb)', [
        fixture.businessA, null, fixture.outputA, 'Unauthorized', JSON.stringify(components),
      ]),
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_bom_version($1,$2,$3,$4,$5::jsonb)', [
        fixture.businessA, null, fixture.foreignProduct, 'Foreign output', JSON.stringify(components),
      ]),
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_bom_version($1,$2,$3,$4,$5::jsonb)', [
        fixture.businessA, null, fixture.outputA, 'Foreign component', JSON.stringify([{
          component_product_id: fixture.foreignProduct,
          component_bom_id: null,
          quantity: 1,
          unit_of_measure: 'unit',
          scrap_pct: 0,
        }]),
      ]),
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.client.query(
      `insert into public.manufacturing_boms(business_id,product_id,version,status,created_by)
       values($1,$2,99,'draft',$3)`,
      [fixture.businessA, fixture.foreignProduct, fixture.ownerA],
    )).rejects.toMatchObject({ code: '23503' });
    await expect(db.client.query(
      `insert into public.manufacturing_bom_lines(bom_id,component_product_id,quantity)
       values($1,$2,1)`,
      [bomId, fixture.foreignProduct],
    )).rejects.toMatchObject({ code: '23514' });

    await db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.manufacturing_bom_activate($1)', [bomId]),
    );
    expect((await db.client.query('select status from public.manufacturing_boms where id=$1', [bomId])).rows[0].status).toBe('active');
    const newVersion = await db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_bom_version($1,$2,$3,$4,$5::jsonb) as id', [
        fixture.businessA, bomId, fixture.outputA, 'Next authorized version', JSON.stringify(components),
      ]),
    );
    expect(newVersion.rows[0].id).not.toBe(bomId);
    expect((await db.client.query(
      'select status,version from public.manufacturing_boms where id=any($1::uuid[]) order by version',
      [[bomId, newVersion.rows[0].id],],
    )).rows).toEqual([
      { status: 'active', version: 1 },
      { status: 'draft', version: 2 },
    ]);

    for (const referencedProductId of [fixture.outputA, fixture.componentA]) {
      await expect(db.client.query(
        'update public.products set business_id=$2 where id=$1',
        [referencedProductId, fixture.businessB],
      )).rejects.toMatchObject({ code: '23503' });
    }
  });

  test(meta('MFG.EXPENSE.PRODUCT-TENANT-BOUNDARY',
    'Expense product links remain tenant-bound on direct writes and save_quick_expense, while a NULL product remains valid.'), async () => {
    const validProductKey = randomUUID();
    const validPayload = quickExpensePayload(
      fixture.businessA, fixture.expenseProductA, fixture.expenseAccountA, validProductKey, 'Same tenant product expense',
    );
    const valid = await db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_quick_expense($1::jsonb) as result', [JSON.stringify(validPayload)]),
    );
    const expenseId = valid.rows[0].result.id as string;
    expect(expenseId).toBeTruthy();
    expect((await db.client.query(
      'select product_id,business_id from public.expense_lines where expense_id=$1', [expenseId],
    )).rows[0]).toEqual({ product_id: fixture.expenseProductA, business_id: fixture.businessA });

    const nullPayload = quickExpensePayload(
      fixture.businessA, null, fixture.expenseAccountA, randomUUID(), 'Valid NULL-product expense',
    );
    const nullProductExpense = await db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_quick_expense($1::jsonb) as result', [JSON.stringify(nullPayload)]),
    );
    expect((await db.client.query(
      'select product_id from public.expense_lines where expense_id=$1', [nullProductExpense.rows[0].result.id],
    )).rows[0].product_id).toBeNull();

    const crossPayload = quickExpensePayload(
      fixture.businessA, fixture.foreignProduct, fixture.expenseAccountA, randomUUID(), 'Cross tenant product must fail',
    );
    await expect(db.commitAsRole('authenticated', fixture.ownerA, (c: any) =>
      c.query('select public.save_quick_expense($1::jsonb)', [JSON.stringify(crossPayload)]),
    )).rejects.toMatchObject({ code: '23503' });

    const directAuthWrite = await db.asRole('authenticated', fixture.ownerA, (c: any) =>
      c.query(
        `insert into public.expense_lines(
           business_id,expense_id,line_number,description,quantity,unit_price,tax_code,
           tax_rate,tax_amount,line_total,product_id,account_id
         ) values($1,$2,2,'Direct cross-tenant expense product',1,25,'none',0,0,25,$3,$4)`,
        [fixture.businessA, expenseId, fixture.foreignProduct, fixture.expenseAccountA],
      ),
    ).then((result: any) => ({ rowCount: result.rowCount, error: null }),
      (error: any) => ({ rowCount: null, error }));
    expect(directAuthWrite.rowCount === 0 || ['42501','23503'].includes(directAuthWrite.error?.code)).toBe(true);

    await expect(db.client.query(
      `insert into public.expense_lines(
         business_id,expense_id,line_number,description,quantity,unit_price,tax_code,
         tax_rate,tax_amount,line_total,product_id,account_id
       ) values($1,$2,2,'Privileged cross-tenant fixture probe',1,25,'none',0,0,25,$3,$4)`,
      [fixture.businessA, expenseId, fixture.foreignProduct, fixture.expenseAccountA],
    )).rejects.toMatchObject({ code: '23503' });

    await expect(db.client.query(
      'update public.products set business_id=$2 where id=$1',
      [fixture.expenseProductA, fixture.businessB],
    )).rejects.toMatchObject({ code: '23503' });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.expenses where business_id=$1 and client_key=$2',
      [fixture.businessA, crossPayload.client_key],
    )).rows[0].count)).toBe(0);
  });
});
