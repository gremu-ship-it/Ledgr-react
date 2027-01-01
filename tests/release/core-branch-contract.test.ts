/**
 * Core branch contract — current enforcing and deliberately non-enforcing surfaces.
 *
 * This is not a claim of app-wide cross-branch isolation.  The eight broad
 * BRANCH.* family stubs in database.test.ts remain BLOCKED under CORE-002/NV-10:
 * they cover a wider product-policy decision that this suite cannot manufacture.
 *
 * This suite instead executes the CURRENT, explicit contract on a full local
 * migration replay: DEC-03's helper matrix, branch-scoped sales/inventory/POS
 * surfaces, the command-only journal boundary, and the intentionally org-wide
 * terminal register.  The last category is asserted as observed behaviour so a
 * later policy change is visible; it is not presented as an isolation PASS.
 *
 * All rows are synthetic.  Every application-role probe is rolled back.  This
 * is repo-built PostgreSQL evidence only, never production equivalence.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { DAY, identities, seedFixture } from './fixtures';
import { evidenceSuite } from './evidence';

const test = evidenceSuite('core-branch-contract');
const SOURCE = [
  'supabase/migrations/20261007000000_p5d_branch_scope_remediation.sql',
  'supabase/migrations/20260930000000_r08_till_context.sql',
  'supabase/migrations/20261218000000_role_aware_financial_rls.sql',
].join('; ');
const LAYER = 'isolated PostgreSQL 17 full migration replay; synthetic two-branch business; authenticated role/JWT simulation; each role probe rolls back';
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'CORE-BRANCH-CONTRACT-2026-12-04',
  source: SOURCE,
  layer: LAYER,
});

type Row = Record<string, unknown>;
type Result = { rows: Row[] };
type Client = { query: (sql: string, values?: unknown[]) => Promise<Result> };

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let orgs: Awaited<ReturnType<typeof seedFixture>>;
let locationA2 = '';
let invoiceA1 = '';
let invoiceA2 = '';
let shiftA2 = '';
let terminalA2 = '';

const count = async (client: Client, sql: string, values: unknown[] = []) =>
  Number((await client.query(sql, values)).rows[0].n);

async function denied(action: () => Promise<unknown>, expectedCode = '42501') {
  let error: { code?: string } | undefined;
  try {
    await action();
  } catch (caught) {
    error = caught as { code?: string };
  }
  expect(error?.code, 'the policy boundary must refuse this direct statement').toBe(expectedCode);
}

beforeAll(async () => {
  db = await createDatabaseFixture();
  orgs = await seedFixture(db.client);
  const c = db.client as unknown as Client;

  locationA2 = String((await c.query(
    "insert into public.inventory_locations(business_id,name,is_default,branch_id) values($1,'Core branch contract A2 store',false,$2) returning id",
    [orgs.A.business, orgs.A.branch2],
  )).rows[0].id);
  await c.query(
    'insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values($1,$2,$3,11,0,900)',
    [orgs.A.business, orgs.A.product, locationA2],
  );

  const invoice = async (branchId: string, suffix: string) => String((await c.query(
    `insert into public.invoices(
       business_id,contact_id,branch_id,currency,discount_amount,discount_percent,
       exchange_rate,invoice_number,invoice_type,issue_date,rate_is_stale,
       status,subtotal,taxable_amount,total_amount,vat_amount,wht_amount,amount_paid
     ) values($1,$2,$3,'MWK',0,0,1,$4,'sales',$5,false,'draft',1,1,1,0,0,0)
     returning id`,
    [orgs.A.business, orgs.A.customer, branchId, `CORE-BRANCH-${suffix}`, DAY],
  )).rows[0].id);
  invoiceA1 = await invoice(orgs.A.branch, 'A1');
  invoiceA2 = await invoice(orgs.A.branch2, 'A2');

  terminalA2 = String((await c.query(
    "insert into public.pos_terminals(business_id,name,branch_id,code) values($1,'Core branch contract A2 till',$2,'CORE-BRANCH-A2') returning id",
    [orgs.A.business, orgs.A.branch2],
  )).rows[0].id);
  shiftA2 = String((await c.query(
    `insert into public.pos_shifts(business_id,cashier_id,cashier_name,opening_cash,status,branch_id,terminal_id)
     values($1,$2,'Core A2 cashier',0,'closed',$3,$4) returning id`,
    [orgs.A.business, identities.A_admin.id, orgs.A.branch2, terminalA2],
  )).rows[0].id);
}, 420000);

afterAll(async () => {
  await db?.cleanup();
});

test(meta(
  'CORE.BRANCH.DEC03.MATRIX',
  'DEC-03 holds at runtime: a branch-assigned cashier reaches only its assigned A1 branch (not A2, NULL, or another business); owner spans own-business A1/A2/NULL; an unlisted NULL-assignment viewer follows the documented legacy org-wide rule.',
), async () => {
  const matrix = (uid: string) => db.asRole('authenticated', uid,
    `select
       public.can_access_branch($1,$2) as a1,
       public.can_access_branch($1,$3) as a2,
       public.can_access_branch($1,null::uuid) as null_branch,
       public.can_access_branch($4,$5) as foreign_business`,
    [orgs.A.business, orgs.A.branch, orgs.A.branch2, orgs.B.business, orgs.B.branch],
  ).then((r) => r.rows[0]);

  await expect(matrix(identities.A_cashier.id)).resolves.toMatchObject({
    a1: true, a2: false, null_branch: false, foreign_business: false,
  });
  await expect(matrix(identities.A_owner.id)).resolves.toMatchObject({
    a1: true, a2: true, null_branch: true, foreign_business: false,
  });
  await expect(matrix(identities.A_viewer.id)).resolves.toMatchObject({
    a1: true, a2: true, null_branch: true, foreign_business: false,
  });
});

test(meta(
  'CORE.BRANCH.SALES-INVOICE-SCOPE',
  'An A1-assigned cashier reads and can create only same-business A1 sales invoices; its A2 invoice is RLS-invisible and a direct A2 insert is refused 42501 before persistence.',
), async () => {
  const cashier = identities.A_cashier.id;
  const visible = await db.asRole('authenticated', cashier,
    `select
       (select count(*)::int from public.invoices where id=$1) as a1,
       (select count(*)::int from public.invoices where id=$2) as a2`,
    [invoiceA1, invoiceA2],
  );
  expect(visible.rows[0]).toMatchObject({ a1: 1, a2: 0 });

  const before = await count(db.client as unknown as Client,
    'select count(*)::int n from public.invoices where invoice_number=$1', ['CORE-BRANCH-DENIED-A2']);
  await denied(() => db.asRole('authenticated', cashier,
    `insert into public.invoices(
       business_id,contact_id,branch_id,currency,discount_amount,discount_percent,
       exchange_rate,invoice_number,invoice_type,issue_date,rate_is_stale,
       status,subtotal,taxable_amount,total_amount,vat_amount,wht_amount,amount_paid
     ) values($1,$2,$3,'MWK',0,0,1,'CORE-BRANCH-DENIED-A2','sales',$4,false,'draft',1,1,1,0,0,0)`,
    [orgs.A.business, orgs.A.customer, orgs.A.branch2, DAY],
  ));
  const after = await count(db.client as unknown as Client,
    'select count(*)::int n from public.invoices where invoice_number=$1', ['CORE-BRANCH-DENIED-A2']);
  expect(after).toBe(before);

  const own = await db.asRole('authenticated', cashier,
    `insert into public.invoices(
       business_id,contact_id,branch_id,currency,discount_amount,discount_percent,
       exchange_rate,invoice_number,invoice_type,issue_date,rate_is_stale,
       status,subtotal,taxable_amount,total_amount,vat_amount,wht_amount,amount_paid
     ) values($1,$2,$3,'MWK',0,0,1,'CORE-BRANCH-ALLOWED-A1','sales',$4,false,'draft',1,1,1,0,0,0)
     returning id`,
    [orgs.A.business, orgs.A.customer, orgs.A.branch, DAY],
  );
  expect(own.rows).toHaveLength(1);
});

test(meta(
  'CORE.BRANCH.INVENTORY-LOCATION-SCOPE',
  'An A1-assigned stock clerk reaches only A1 through can_access_location and inventory_locations RLS. Inventory balances are readable only for permitted locations, and direct stock movement writes to A2 are denied; installed inventory policies retain their location-derived predicates.',
), async () => {
  const clerk = identities.A_stock_clerk.id;

  const helper = await db.asRole('authenticated', clerk,
    'select public.can_access_location($1,$2) as own_location, public.can_access_location($1,$3) as other_location',
    [orgs.A.business, orgs.A.location, locationA2],
  );

  expect(helper.rows[0]).toMatchObject({
    own_location: true,
    other_location: false,
  });

  const visible = await db.asRole('authenticated', clerk,
    `select
       (select count(*)::int from public.inventory_locations where id=$1) as own_location,
       (select count(*)::int from public.inventory_locations where id=$2) as other_location`,
    [orgs.A.location, locationA2],
  );

  expect(visible.rows[0]).toMatchObject({
    own_location: 1,
    other_location: 0,
  });

  const fixtureRows = await (db.client as unknown as Client).query(
    `select location_id, count(*)::int as row_count
       from public.inventory_balances
      where business_id = $1
        and product_id = $2
      group by location_id
      order by location_id`,
    [orgs.A.business, orgs.A.product],
  );

  expect(fixtureRows.rows).toEqual(expect.arrayContaining([
    { location_id: orgs.A.location, row_count: 1 },
    { location_id: locationA2, row_count: 1 },
  ]));

  const visibleRows = await db.asRole('authenticated', clerk,
    `select location_id, count(*)::int as row_count
       from public.inventory_balances
      where business_id = $1
        and product_id = $2
      group by location_id
      order by location_id`,
    [orgs.A.business, orgs.A.product],
  );

  expect(visibleRows.rows).toEqual([
    { location_id: orgs.A.location, row_count: 1 },
  ]);

  await denied(() => db.asRole('authenticated', clerk,
    `insert into public.stock_movements(
       business_id,product_id,location_id,movement_type,movement_date,quantity,unit_cost,notes
     ) values($1,$2,$3,'adjustment_in',$4,1,900,'Core branch contract denied A2 movement')`,
    [orgs.A.business, orgs.A.product, locationA2, DAY],
  ));

  const policies = await (db.client as unknown as Client).query(
    `select tablename, coalesce(qual, with_check) as predicate
       from pg_policies
      where schemaname='public'
        and policyname in ('inventory_balances_member_read','stock_movements_writer_insert')
      order by tablename`,
  );

  expect(policies.rows).toHaveLength(2);

  for (const row of policies.rows) {
    expect(String(row.predicate)).toContain('can_access_location');
  }
});

test(meta(
  'CORE.BRANCH.POS-SHIFT-VS-TERMINAL',
  'The till family’s shift row is branch-scoped (A1 cashier cannot read A2; owner can), while the current POS terminal register intentionally remains member-visible across A1/A2. The latter is a documented non-enforcing contract row, not an isolation PASS.',
), async () => {
  const cashierShift = await db.asRole('authenticated', identities.A_cashier.id,
    'select count(*)::int n from public.pos_shifts where id=$1', [shiftA2]);
  const ownerShift = await db.asRole('authenticated', identities.A_owner.id,
    'select count(*)::int n from public.pos_shifts where id=$1', [shiftA2]);
  const cashierTerminal = await db.asRole('authenticated', identities.A_cashier.id,
    'select count(*)::int n from public.pos_terminals where id=$1', [terminalA2]);

  expect(cashierShift.rows[0].n).toBe(0);
  expect(ownerShift.rows[0].n).toBe(1);
  expect(cashierTerminal.rows[0].n).toBe(1);
});

test(meta(
  'CORE.BRANCH.JOURNAL-COMMAND-ONLY',
  'Direct journal DML is refused 42501 even for an own-business org-wide accountant and an A2 branch target; command-only RLS prevents a caller from treating raw table access as a cross-branch write route.',
), async () => {
  const before = await count(db.client as unknown as Client,
    'select count(*)::int n from public.journal_entries where entry_number=$1', ['CORE-BRANCH-DIRECT-JOURNAL']);
  await denied(() => db.asRole('authenticated', identities.A_accountant.id,
    `insert into public.journal_entries(
       business_id,branch_id,currency,description,entry_date,entry_number,exchange_rate,status
     ) values($1,$2,'MWK','Core branch command-only probe',$3,'CORE-BRANCH-DIRECT-JOURNAL',1,'draft')`,
    [orgs.A.business, orgs.A.branch2, DAY],
  ));
  const after = await count(db.client as unknown as Client,
    'select count(*)::int n from public.journal_entries where entry_number=$1', ['CORE-BRANCH-DIRECT-JOURNAL']);
  expect(after).toBe(before);
});
