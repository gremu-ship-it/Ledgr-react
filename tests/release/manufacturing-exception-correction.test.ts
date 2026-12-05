/** Manufacturing exception & correction paths — MRP and returns (RESUME Session 2, item 5).
 *
 * Complements the existing coverage (manufacturing-mrp.test.ts = netting happy path;
 * manufacturing-work-orders.test.ts = WO lifecycle basics incl. RETURN.ACTUAL and
 * CANCEL.*). This suite probes the EXCEPTION and CORRECTION surfaces:
 *
 *   MRP:      horizon/limit refusals, demand-line validation, non-writer refusal,
 *             zero-stock netting, full-coverage + empty-demand runs, BOM depth > 20,
 *             conversion guards (buy / double / dismissed / unknown), the
 *             superseded-BOM → re-run correction loop, and the dismiss correction
 *             path enforced by the column-level UPDATE grant.
 *   Returns:  refusal battery (qty, unknown WO, non-component, draft, cancelled,
 *             completed), the principal-approved over-return refusal/zero-write
 *             contract (MFG-001, implemented and covered below), double-return
 *             (no idempotency key — measured), closed-period refusal + restoration,
 *             and cancel-after-return (the transaction-netted correction path,
 *             incl. the idempotent second cancel).
 *
 * Pattern: committed transactions via commitAsRole (same as manufacturing-mrp.test.ts);
 * every refusal runs inside db.asRole, which always rolls back. Each test builds its
 * own products/BOMs/WOs, so committed state cannot cross tests. Synthetic data only.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { identities, seedFixture } from './fixtures';
import { Blocked, ObservedFailure, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('manufacturing-exception-correction');
const meta = (id: string, expected: string) => ({
  id, expected,
  remediation: 'RESUME-Session-2 item 5',
  source: 'supabase/migrations/20270202000000_guard_mfg_material_return_net_consumption.sql; 20261124000000_manufacturing_mrp.sql; 20261105000001_manufacturing_work_orders.sql; 20261014000000_period_lock_and_invoice_approval.sql',
  layer: 'Isolated PostgreSQL 17 full migration replay; synthetic tenant identities/products; authenticated-owner RPC calls; no customer data.',
});

type Q = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, any>[] }> };

let db: Awaited<ReturnType<typeof createDatabaseFixture>> | undefined;
let orgs: Awaited<ReturnType<typeof seedFixture>> | undefined;
let businessId = '';
let rawLocationId = '';
let setupError = '';
let sku = 0;

const ownerId = identities.A_owner.id;
const foreignId = identities.B_owner.id;

async function scalar(sql: string, values: unknown[] = []) {
  const result = await db!.client.query(sql, values);
  return result.rows[0];
}
async function commitScalar(sql: string, values: unknown[] = []) {
  const result = await db!.commitAsRole('authenticated', ownerId, sql, values);
  return Object.values(result.rows[0] ?? {})[0];
}
/** Refusal probe: runs inside asRole (always rolls back); asserts SQLSTATE + optional message fragment. */
async function refusal(run: (c: Q) => Promise<unknown>, code: string, messagePart?: string) {
  let err: any = null;
  try { await db!.asRole('authenticated', ownerId, async (c: Q) => { await run(c); }); }
  catch (e) { err = e; }
  expect(err, 'expected a refusal, but the operation succeeded').toBeTruthy();
  expect(String(err.code ?? '(none)')).toBe(code);
  if (messagePart) expect(String(err.message)).toContain(messagePart);
}

async function newProduct(name: string, type: string, price = 10) {
  return await scalar(
    `insert into public.products
       (business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code)
     values($1,$2,$3,0,$4,'MWK',$5,true,'none','none') returning id`,
    [businessId, `R13 MFG-EX ${name}`, `R13-MFGEX-${++sku}`, price, type],
  ).then((r) => r.id as string);
}
async function createBom(productId: string, component: { productId?: string; bomId?: string; quantity: number }, version = 1) {
  const bomId = await commitScalar(
    `insert into public.manufacturing_boms(business_id,product_id,version,status,created_by)
     values($1,$2,$3,'draft',$4) returning id`,
    [businessId, productId, version, ownerId],
  ) as string;
  await db!.client.query(
    `insert into public.manufacturing_bom_lines(bom_id,component_product_id,component_bom_id,quantity,unit_of_measure,scrap_pct)
     values($1,$2,$3,$4,'ea',0)`,
    [bomId, component.productId ?? null, component.bomId ?? null, component.quantity],
  );
  await commitScalar('select public.manufacturing_bom_activate($1::uuid)', [bomId]);
  return bomId;
}
async function seedStock(productId: string, qty: number) {
  await db!.client.query(
    `insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost)
     values($1,$2,$3,$4,0,10)`,
    [businessId, productId, rawLocationId, qty],
  );
}
async function stockOf(productId: string) {
  return Number((await scalar(
    'select quantity_on_hand::numeric q from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3',
    [businessId, productId, rawLocationId],
  )).q);
}
async function newWo(productId: string, qty: number, release = true) {
  const wo = await commitScalar(
    'select public.manufacturing_wo_create($1,$2,$3,null,null,null,null,null) as r',
    [businessId, productId, qty],
  ) as string;
  if (release) await commitScalar('select public.manufacturing_wo_release($1)', [wo]);
  return wo;
}
const consume = (wo: string, component: string, qty: number) =>
  commitScalar('select public.manufacturing_wo_record_consumption($1,null,$2,$3,null,null)', [wo, component, qty]);
const returnMat = (wo: string, component: string, qty: number) =>
  commitScalar('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [wo, component, qty]);
async function woNumberOf(wo: string) {
  return (await scalar('select work_order_number from public.manufacturing_work_orders where id=$1', [wo])).work_order_number as string;
}
async function consumedOf(wo: string, component: string) {
  return Number((await scalar(
    'select actual_quantity_consumed::numeric q from public.manufacturing_work_order_lines where work_order_id=$1 and component_product_id=$2',
    [wo, component],
  )).q);
}
const today = async () => String((await scalar('select current_date::text')).current_date ?? (await scalar('select current_date::text')));
async function runMrp(demand: unknown[]) {
  const d = await today();
  return await commitScalar(
    'select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb) as id',
    [businessId, d, d, JSON.stringify(demand)],
  ) as string;
}
async function recsOf(runId: string) {
  return (await db!.client.query(
    `select id::text id,product_id,recommendation_type,gross_requirement::numeric gross,on_hand_quantity::numeric on_hand,
            net_requirement::numeric net,bom_id,status,converted_work_order_id
       from public.manufacturing_mrp_recommendations where run_id=$1`,
    [runId],
  )).rows;
}
async function runCounts(runId: string) {
  const r = await scalar(
    'select recommendation_count::int rc, make_count::int mc, buy_count::int bc from public.manufacturing_mrp_runs where id=$1',
    [runId],
  );
  return [r.rc, r.mc, r.bc];
}
async function journalByDescription(description: string) {
  const je = await scalar('select id::text id from public.journal_entries where description=$1', [description]);
  if (!je) return null;
  const totals = await scalar(
    `select coalesce(sum(case when is_debit then amount_base else 0 end),0)::numeric dr,
            coalesce(sum(case when not is_debit then amount_base else 0 end),0)::numeric cr
       from public.journal_lines where journal_entry_id=$1`,
    [je.id],
  );
  return { id: je.id, dr: Number(totals.dr), cr: Number(totals.cr) };
}

beforeAll(async () => {
  try {
    db = await createDatabaseFixture();
    orgs = await seedFixture(db.client);
    businessId = (await commitScalar(
      `select public.create_business_with_owner(
         'R13 MFG Exceptions Co','R13',null,null,null,false,'MWK','07-01','UTC',
         null,null,'Malawi',null,null,null,'INV','EXP','PAY','FOR_PROFIT',array['MANUFACTURING']) as id`,
    )) as string;
    // Enterprise-entitled, as in manufacturing-mrp.test.ts: this suite tests
    // exception semantics, not billing policy.
    await db!.client.query(
      "update public.businesses set plan_tier='enterprise', plan_expires_at='2099-01-01' where id=$1",
      [businessId],
    );
    await commitScalar('select public.provision_manufacturing_defaults($1,$2)', [businessId, ownerId]);
    await commitScalar('select public.provision_manufacturing_coa_accounts($1)', [businessId]);
    const loc = await db!.client.query(
      `select id from public.inventory_locations where business_id=$1 and location_type='raw_materials_store' limit 1`,
      [businessId],
    );
    rawLocationId = loc.rows[0]?.id as string;
  } catch (error) {
    setupError = safeError(error);
    await db?.cleanup();
    db = undefined;
  }
});
afterAll(async () => { await db?.cleanup(); });

function ready() {
  if (!db) throw new Blocked(`Database bootstrap/replay unavailable: ${setupError}`);
  if (!orgs || !businessId || !rawLocationId) throw new Blocked(`Synthetic fixture setup unavailable: ${setupError}`);
}

// ── MRP exception paths ─────────────────────────────────────────────────────

test(meta('MFG.MRPEX.HORIZON-AND-LIMITS',
  'run_mrp refuses an inverted horizon, a >365-day span, a non-array demand payload and >500 demand lines — all 22023, no run persisted; the first valid run is run_number 1.'),
async () => {
  ready();
  const d = await today();
  const prod = await newProduct('horizon', 'raw_material');
  await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
    [businessId, d, '2000-01-01', '[]']), '22023', 'valid MRP planning horizon');
  await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
    [businessId, d, `${Number(d.slice(0, 4)) + 2}-${d.slice(5)}`, '[]']), '22023', 'cannot exceed 366 days');
  await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
    [businessId, d, d, '{"not":"an array"}']), '22023', 'must be an array');
  const many = Array.from({ length: 501 }, () => ({ product_id: prod, quantity: 1, required_date: d }));
  await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
    [businessId, d, d, JSON.stringify(many)]), '22023', 'at most 500 demand lines');
  expect((await scalar('select count(*)::int n from public.manufacturing_mrp_runs where business_id=$1', [businessId])).n).toBe(0);
  const runId = await runMrp([]);
  expect((await scalar('select run_number::int n from public.manufacturing_mrp_runs where id=$1', [runId])).n).toBe(1);
});

test(meta('MFG.MRPEX.DEMAND-VALIDATION',
  'Demand lines referencing an inactive product, another business\'s product, a non-positive quantity, or a date outside the horizon are each refused 22023 with the demand-line message; no run is persisted.'),
async () => {
  ready();
  const d = await today();
  const active = await newProduct('demand-active', 'raw_material');
  const inactive = await newProduct('demand-inactive', 'raw_material');
  await db!.client.query('update public.products set is_active=false where id=$1', [inactive]);
  const foreign = await scalar(
    `insert into public.products(business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code)
     values($1,'R13 foreign','R13-FOREIGN',0,10,'MWK','raw_material',true,'none','none') returning id`,
    [orgs!.B.business],
  ).then((r) => r.id as string);
  const badLines: Array<[unknown, unknown, unknown]> = [
    [inactive, 1, d],
    [foreign, 1, d],
    [active, 0, d],
    [active, -5, d],
    [active, 1, '2000-01-01'],
  ];
  for (const [product, quantity, required] of badLines) {
    await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
      [businessId, d, d, JSON.stringify([{ product_id: product, quantity, required_date: required }])]),
      '22023', 'Each demand line must reference');
  }
  expect((await scalar('select count(*)::int n from public.manufacturing_mrp_runs where business_id=$1', [businessId])).n).toBe(1);
});

test(meta('MFG.MRPEX.AUTH-REFUSED',
  'A user who is not an owner/admin/manager of the business cannot run MRP: _mfg_wo_writer refuses 42501.'),
async () => {
  ready();
  const d = await today();
  let err: any = null;
  try {
    await db!.asRole('authenticated', foreignId, async (c: Q) => {
      await c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)', [businessId, d, d, '[]']);
    });
  } catch (e) { err = e; }
  expect(err, 'expected a refusal for a non-member actor').toBeTruthy();
  expect(String(err.code ?? '(none)')).toBe('42501');
  expect(String(err.message)).toContain('You are not a member of this business.');
});

test(meta('MFG.MRPEX.ZERO-STOCK-NETTING',
  'With zero stock and zero open supply, demand for 5 assemblies (BOM 2×component) nets to make 5 + buy 10, with the make rec carrying the active BOM id and the buy rec a null bom_id; run counts are 2/1/1.'),
async () => {
  ready();
  const assembly = await newProduct('net-assembly', 'finished_good');
  const component = await newProduct('net-component', 'raw_material');
  await createBom(assembly, { productId: component, quantity: 2 });
  const runId = await runMrp([{ product_id: assembly, quantity: 5, required_date: await today() }]);
  const rows = await recsOf(runId);
  expect(rows).toHaveLength(2);
  const byType = Object.fromEntries(rows.map((r: any) => [r.recommendation_type, r]));
  expect(byType.make.product_id).toBe(assembly); expect(Number(byType.make.gross)).toBe(5); expect(Number(byType.make.on_hand)).toBe(0); expect(Number(byType.make.net)).toBe(5); expect(byType.make.status).toBe('open');
  expect(byType.make.bom_id).toBeTruthy();
  expect(byType.buy.product_id).toBe(component); expect(Number(byType.buy.gross)).toBe(10); expect(Number(byType.buy.on_hand)).toBe(0); expect(Number(byType.buy.net)).toBe(10); expect(byType.buy.status).toBe('open'); expect(byType.buy.bom_id).toBeNull();
  expect(await runCounts(runId)).toEqual([2, 1, 1]);
});

test(meta('MFG.MRPEX.FULL-COVERAGE-AND-EMPTY',
  'A demand fully covered by stock produces a persisted run with zero recommendations and zero counts; an empty demand array likewise produces an empty run (the boundary: net ≤ 0 never yields a rec, and runs are immutable snapshots either way).'),
async () => {
  ready();
  const assembly = await newProduct('cover-assembly', 'finished_good');
  const component = await newProduct('cover-component', 'raw_material');
  await createBom(assembly, { productId: component, quantity: 2 });
  await seedStock(assembly, 5);
  const covered = await runMrp([{ product_id: assembly, quantity: 2, required_date: await today() }]);
  expect(await recsOf(covered)).toHaveLength(0);
  expect(await runCounts(covered)).toEqual([0, 0, 0]);
  const empty = await runMrp([]);
  expect(await recsOf(empty)).toHaveLength(0);
  expect(await runCounts(empty)).toEqual([0, 0, 0]);
});

test(meta('MFG.MRPEX.DEPTH-LIMIT',
  'A 22-product BOM chain drives the worklist to depth 21; run_mrp refuses with the MRP depth guard (22023) and persists no run.'),
async () => {
  ready();
  const products: string[] = [];
  for (let i = 1; i <= 22; i += 1) products.push(await newProduct(`depth-${i}`, i === 1 ? 'finished_good' : 'raw_material'));
  for (let i = 1; i <= 21; i += 1) {
    await createBom(products[i - 1]!, { productId: products[i], quantity: 1 });
  }
  const before = (await scalar('select count(*)::int n from public.manufacturing_mrp_runs where business_id=$1', [businessId])).n;
  const d = await today();
  await refusal((c) => c.query('select public.run_mrp($1::uuid,$2::date,$3::date,$4::jsonb)',
    [businessId, d, d, JSON.stringify([{ product_id: products[0], quantity: 1, required_date: d }])]),
    '22023', 'BOM nesting exceeds the supported MRP depth of 20.');
  expect((await scalar('select count(*)::int n from public.manufacturing_mrp_runs where business_id=$1', [businessId])).n).toBe(before);
});

test(meta('MFG.MRPEX.CONVERT-GUARDS',
  'Conversion refuses buy recs, already-converted recs and dismissed recs (22023 "Only open make recommendations") and unknown ids (P0002); a valid conversion creates the draft WO at the net quantity and links both sides.'),
async () => {
  ready();
  const assembly = await newProduct('conv-assembly', 'finished_good');
  const component = await newProduct('conv-component', 'raw_material');
  await createBom(assembly, { productId: component, quantity: 2 });
  const runId = await runMrp([{ product_id: assembly, quantity: 3, required_date: await today() }]);
  const rows = await recsOf(runId);
  const buy = rows.find((r: any) => r.recommendation_type === 'buy')!;
  const make = rows.find((r: any) => r.recommendation_type === 'make')!;
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', [buy.id]), '22023', 'Only open make');
  const wo = await commitScalar('select public.convert_mrp_recommendation($1) as id', [(make as any).id]) as string;
  const woRow = await scalar('select status, planned_quantity::numeric pq from public.manufacturing_work_orders where id=$1', [wo]);
  expect(woRow.status).toBe('draft'); expect(Number(woRow.pq)).toBe(3);
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', [(make as any).id]), '22023', 'Only open make');
  await commitScalar(
    "update public.manufacturing_mrp_recommendations set status='dismissed', dismissed_at=now(), dismissed_by=$1 where id=$2",
    [ownerId, (buy as any).id],
  );
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', [(buy as any).id]), '22023', 'Only open make');
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', ['00000000-0000-4000-8000-000000000001']), 'P0002', 'not found');
  const linked = await scalar(
    'select status, converted_work_order_id::text w from public.manufacturing_mrp_recommendations where id=$1', [(make as any).id],
  );
  expect(linked).toMatchObject({ status: 'converted', w: wo });
});

test(meta('MFG.MRPEX.SUPERSEDED-BOM-RERUN',
  'The correction loop: activating BOM v2 archives v1; the stale open rec then refuses conversion ("Run MRP again before converting", 22023); re-running MRP produces run_number+1 with fresh open recs on v2 that convert to a draft WO; the stale rec stays open (dismiss-or-ignore, never edited).'),
async () => {
  ready();
  const assembly = await newProduct('sup-assembly', 'finished_good');
  const component = await newProduct('sup-component', 'raw_material');
  const v1 = await createBom(assembly, { productId: component, quantity: 3 }, 1);
  const run1 = await runMrp([{ product_id: assembly, quantity: 4, required_date: await today() }]);
  const stale = (await recsOf(run1)).find((r: any) => r.recommendation_type === 'make') as any;
  expect(stale.bom_id).toBe(v1);
  const v2 = await createBom(assembly, { productId: component, quantity: 3 }, 2);
  expect((await scalar('select status from public.manufacturing_boms where id=$1', [v1])).status).toBe('archived');
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', [stale.id]), '22023', 'Run MRP again before converting');
  const run2 = await runMrp([{ product_id: assembly, quantity: 4, required_date: await today() }]);
  expect((await scalar('select run_number::int n from public.manufacturing_mrp_runs where id=$1', [run2])).n)
    .toBe((await scalar('select run_number::int n from public.manufacturing_mrp_runs where id=$1', [run1])).n + 1);
  const fresh = (await recsOf(run2)).find((r: any) => r.recommendation_type === 'make') as any;
  expect(fresh.bom_id).toBe(v2);
  expect(Number(fresh.net)).toBe(4);
  const wo = await commitScalar('select public.convert_mrp_recommendation($1) as id', [fresh.id]) as string;
  expect(Number((await scalar('select planned_quantity::numeric pq from public.manufacturing_work_orders where id=$1', [wo])).pq)).toBe(4);
  expect((await scalar('select status from public.manufacturing_mrp_recommendations where id=$1', [stale.id])).status).toBe('open');
});

test(meta('MFG.MRPEX.DISMISS-COLUMN-GRANT',
  'The dismissal correction path is column-grant enforced: authenticated writers may update only (status, dismissed_at, dismissed_by); touching net_requirement is refused 42501; a dismissed rec cannot convert; dismissal does not suppress a later run (fresh recs are produced).'),
async () => {
  ready();
  const assembly = await newProduct('dis-assembly', 'finished_good');
  const component = await newProduct('dis-component', 'raw_material');
  await createBom(assembly, { productId: component, quantity: 2 });
  const run1 = await runMrp([{ product_id: assembly, quantity: 6, required_date: await today() }]);
  const make = (await recsOf(run1)).find((r: any) => r.recommendation_type === 'make') as any;
  await commitScalar(
    "update public.manufacturing_mrp_recommendations set status='dismissed', dismissed_at=now(), dismissed_by=$1 where id=$2",
    [ownerId, make.id],
  );
  expect((await scalar('select status from public.manufacturing_mrp_recommendations where id=$1', [make.id])).status).toBe('dismissed');
  await refusal((c) => c.query(
    'update public.manufacturing_mrp_recommendations set net_requirement=999 where id=$1', [make.id]),
    '42501');
  await refusal((c) => c.query('select public.convert_mrp_recommendation($1)', [make.id]), '22023', 'Only open make');
  const run2 = await runMrp([{ product_id: assembly, quantity: 6, required_date: await today() }]);
  const again = (await recsOf(run2)).find((r: any) => r.recommendation_type === 'make');
  expect(again).toBeTruthy();
  expect(Number(again!.net)).toBe(6);
});

// ── Return exception paths ──────────────────────────────────────────────────

test(meta('MFG.RETEX.REFUSALS',
  'manufacturing_wo_record_return refuses: non-positive quantities (22023 "greater than zero"), an unknown WO (P0002), a product that is not a component (22023), and draft, cancelled, or completed WOs (22023 "released or in-progress").'),
async () => {
  ready();
  const output = await newProduct('ret-output', 'finished_good');
  const component = await newProduct('ret-component', 'raw_material');
  const stranger = await newProduct('ret-stranger', 'raw_material');
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 20);
  const draft = await newWo(output, 1, false);
  const released = await newWo(output, 1);
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [draft, component, 1]), '22023', 'released or in-progress');
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [released, component, 0]), '22023', 'greater than zero');
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [released, component, -2]), '22023', 'greater than zero');
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', ['00000000-0000-4000-8000-000000000002', component, 1]), 'P0002', 'not found');
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [released, stranger, 1]), '22023', 'not a component');
  const cancelled = await newWo(output, 1);
  await consume(cancelled, component, 6);
  await commitScalar('select public.manufacturing_wo_cancel($1)', [cancelled]);
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [cancelled, component, 1]), '22023', 'this one is cancelled');
  // Principal disposition for MFG-001 also requires the bound to remain safe
  // after completion. The current lifecycle rejects a completed WO outright;
  // pin that fail-closed behaviour until a batch-fix decision changes it.
  const completed = await newWo(output, 1);
  await db!.client.query("update public.manufacturing_work_orders set status='completed' where id=$1", [completed]);
  await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [completed, component, 1]), '22023', 'released or in-progress');
});

test(meta('MFG.RETEX.OVERRETURN-CLAMP',
  'MFG-001 accepted disposition (a): a return above net consumption for THIS component line must refuse SQLSTATE 22023 and leave the consumed counter, stock, material transactions, return journal and audit-log count unchanged (zero writes). The batch fix must hold the component row lock so concurrent returns cannot exceed the same bound.'),
async () => {
  ready();
  const output = await newProduct('over-output', 'finished_good');
  const component = await newProduct('over-component', 'raw_material', 10);
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 10);
  const wo = await newWo(output, 1);
  await consume(wo, component, 6);
  const returnDescription = `Work order ${await woNumberOf(wo)} — materials returned from production`;
  const before = {
    consumed: await consumedOf(wo, component),
    stock: await stockOf(component),
    transactions: Number((await db!.client.query(
      "select count(*)::int n from public.manufacturing_material_transactions where work_order_id=$1 and transaction_type='return'", [wo],
    )).rows[0].n),
    journals: Number((await db!.client.query(
      'select count(*)::int n from public.journal_entries where description=$1', [returnDescription],
    )).rows[0].n),
    auditRows: Number((await db!.client.query(
      'select count(*)::int n from public.audit_log where business_id=$1', [businessId],
    )).rows[0].n),
  };
  let caught: { code?: string; message?: string } | undefined;
  try { await returnMat(wo, component, 10); }
  catch (error) { caught = error as { code?: string; message?: string }; }
  const after = {
    consumed: await consumedOf(wo, component),
    stock: await stockOf(component),
    transactions: Number((await db!.client.query(
      "select count(*)::int n from public.manufacturing_material_transactions where work_order_id=$1 and transaction_type='return'", [wo],
    )).rows[0].n),
    journals: Number((await db!.client.query(
      'select count(*)::int n from public.journal_entries where description=$1', [returnDescription],
    )).rows[0].n),
    auditRows: Number((await db!.client.query(
      'select count(*)::int n from public.audit_log where business_id=$1', [businessId],
    )).rows[0].n),
  };
  if (!caught) {
    throw new ObservedFailure(
      `Over-return was accepted; required SQLSTATE 22023. before=${JSON.stringify(before)} after=${JSON.stringify(after)}.`,
    );
  }
  if (caught.code !== '22023') {
    throw new ObservedFailure(`Over-return refused with ${caught.code ?? 'no SQLSTATE'}; required SQLSTATE 22023.`);
  }
  expect(after).toEqual(before);
});

test(meta('MFG.RETEX.CONCURRENT-OVERRETURN',
  'MFG-001 concurrency acceptance: two independent authenticated connections submit returns with distinct valid run correlation ids against the same component balance. The first locks and commits 4 of 6 net-consumed units; the waiting second submission re-reads 2 and is refused 22023, leaving one return, stock 8, and consumed 2.'),
async () => {
  ready();
  if (!db!.createSecondClient) throw new Blocked('Second-connection harness unavailable');

  const output = await newProduct('race-output', 'finished_good');
  const component = await newProduct('race-component', 'raw_material', 10);
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 10);
  const wo = await newWo(output, 10);

  // Create two real, distinct production-run ids. They are distinct correlation
  // inputs to the two return submissions, so this is not a duplicate/replay
  // scenario disguised as a cumulative-bound race.
  const runA = await commitScalar('select public.manufacturing_wo_record_run($1,$2,0,$3)', [wo, 3, 'MFG-001 race run A']) as string;
  const runB = await commitScalar('select public.manufacturing_wo_record_run($1,$2,0,$3)', [wo, 3, 'MFG-001 race run B']) as string;
  expect(await consumedOf(wo, component)).toBe(6);
  expect(await stockOf(component)).toBe(4);

  const second = await db!.createSecondClient();
  try {
    await db!.beginAsRole('authenticated', ownerId);
    await second.beginAsRole('authenticated', ownerId);

    const first = await db!.client.query(
      'select public.manufacturing_wo_record_return($1,$2,$3,$4,null,$5) as id',
      [wo, runA, component, 4, 'MFG-001 race submission A'],
    );
    expect(first.rows[0]?.id).toBeTruthy();

    let secondFinished = false;
    const pendingSecond = second.client.query(
      'select public.manufacturing_wo_record_return($1,$2,$3,$4,null,$5) as id',
      [wo, runB, component, 4, 'MFG-001 race submission B'],
    ).then(
      (result: { rows: Record<string, unknown>[] }) => {
        secondFinished = true;
        return { ok: true as const, result };
      },
      (error: { code?: string; message?: string }) => {
        secondFinished = true;
        return { ok: false as const, error };
      },
    );

    // The second connection must block on the work-order/component locks held
    // by the first transaction. A single-client queue could never prove this.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondFinished).toBe(false);

    await db!.commitTx();
    const outcome = await pendingSecond;
    // A refused statement leaves this transaction aborted; roll it back rather
    // than committing anything should a future regression make it succeed.
    await second.rollbackTx();

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('22023');
      expect(outcome.error.message ?? '').toContain('exceeds the net consumed quantity');
    }
    expect(await consumedOf(wo, component)).toBe(2);
    expect(await stockOf(component)).toBe(8);
    const returns = (await db!.client.query(
      "select run_id::text, notes from public.manufacturing_material_transactions where work_order_id=$1 and transaction_type='return' order by recorded_at",
      [wo],
    )).rows;
    expect(returns).toEqual([{ run_id: runA, notes: 'MFG-001 race submission A' }]);
  } finally {
    await db!.rollbackTx().catch(() => {});
    await second.rollbackTx().catch(() => {});
    await second.close();
  }
});

test(meta('MFG.RETEX.DOUBLE-RETURN',
  'Returns carry no idempotency key: the same return recorded twice posts twice (two transactions, stock in twice, consumed counter decremented twice). Measured so the absence of double-return protection is on the record.'),
async () => {
  ready();
  const output = await newProduct('dbl-output', 'finished_good');
  const component = await newProduct('dbl-component', 'raw_material');
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 10);
  const wo = await newWo(output, 1);
  await consume(wo, component, 10);
  expect(await stockOf(component)).toBe(0);
  await returnMat(wo, component, 4);
  await returnMat(wo, component, 4);
  const txns = (await db!.client.query(
    "select quantity::numeric q from public.manufacturing_material_transactions where work_order_id=$1 and transaction_type='return' order by q", [wo],
  )).rows;
  expect(txns).toHaveLength(2);
  expect(await consumedOf(wo, component)).toBe(2);
  expect(await stockOf(component)).toBe(8);
});

test(meta('MFG.RETEX.PERIOD-CLOSED',
  'With a closed accounting period covering today, both the return and the consumption refuse 22023 "period-closed" (the shared period guard); reopening the period (owner RPC with a written reason) restores the operations (the guard is period-driven, not stateful).'),
async () => {
  ready();
  const output = await newProduct('per-output', 'finished_good');
  const component = await newProduct('per-component', 'raw_material');
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 20);
  const wo = await newWo(output, 1);
  // A lawful return needs a real net-consumed balance. This also ensures the
  // post-reopen success below tests the period guard rather than the MFG-001
  // over-return refusal.
  await consume(wo, component, 5);
  const d = await today();
  const periodId = (await scalar(
    'insert into public.accounting_periods(business_id,name,is_closed,period_start,period_end) values($1,$2,false,$3,$4) returning id',
    [businessId, 'R13 closed probe', `${Number(d.slice(0, 4)) - 1}-01-01`, d],
  )).id as string;
  // close_accounting_period refuses a period that has not ended; force the closed
  // flag directly so the probe covers the shared period guard, not the close RPC.
  await db!.client.query('update public.accounting_periods set is_closed=true where id=$1', [periodId]);
  try {
    await refusal((c) => c.query('select public.manufacturing_wo_record_return($1,null,$2,$3,null,null)', [wo, component, 5]), '22023', 'period-closed');
    await refusal((c) => c.query('select public.manufacturing_wo_record_consumption($1,null,$2,$3,null,null)', [wo, component, 5]), '22023', 'period-closed');
  } finally {
    await commitScalar('select public.reopen_accounting_period($1,$2)', [periodId, 'R13 exception-correction probe reopening its own fixture period']);
  }
  await returnMat(wo, component, 5);
  expect((await db!.client.query(
    "select count(*)::int n from public.manufacturing_material_transactions where work_order_id=$1 and transaction_type='return'", [wo],
  )).rows[0].n).toBe(1);
});

// ── Return correction path ──────────────────────────────────────────────────

test(meta('MFG.RETCOR.CANCEL-AFTER-RETURN',
  'The correction path for a wrong return is cancellation: the reversal is transaction-netted (SUM(consume) − SUM(return) = 6 of 10), stock returns to the pre-consumption baseline (10), the reversal journal is balanced at net×price (60), the WO ends cancelled with completed_quantity 0 and the consumed counter reset; a second cancel is a silent no-op (idempotent — no double reversal).'),
async () => {
  ready();
  const output = await newProduct('cor-output', 'finished_good');
  const component = await newProduct('cor-component', 'raw_material', 10);
  await createBom(output, { productId: component, quantity: 1 });
  await seedStock(component, 10);
  const wo = await newWo(output, 1);
  const number = await woNumberOf(wo);
  await consume(wo, component, 10);
  await returnMat(wo, component, 4);
  expect(await stockOf(component)).toBe(4);
  await commitScalar('select public.manufacturing_wo_cancel($1)', [wo]);
  expect(await stockOf(component)).toBe(10);
  const woRow = await scalar(
    "select status, completed_quantity::numeric cq from public.manufacturing_work_orders where id=$1", [wo],
  );
  expect(woRow.status).toBe('cancelled'); expect(Number(woRow.cq)).toBe(0);
  const txns = (await db!.client.query(
    `select transaction_type, quantity::numeric q, notes from public.manufacturing_material_transactions
      where work_order_id=$1 order by q desc, transaction_type`, [wo],
  )).rows;
  expect(txns.map((t: any) => [t.transaction_type, Number(t.q)])).toEqual([['consume', 10], ['return', 6], ['return', 4]]);
  expect(txns.some((t: any) => String(t.notes ?? '').startsWith('Cancellation reversal for'))).toBe(true);
  const journal = await journalByDescription(`Cancellation of work order ${number} — materials returned to store`);
  expect(journal).toBeTruthy();
  expect(journal!.dr).toBe(60);
  expect(journal!.cr).toBe(60);
  expect(await consumedOf(wo, component)).toBe(0);
  // Idempotent second cancel: silent no-op, nothing reverses twice.
  await commitScalar('select public.manufacturing_wo_cancel($1)', [wo]);
  expect(await stockOf(component)).toBe(10);
  expect((await db!.client.query(
    'select count(*)::int n from public.manufacturing_material_transactions where work_order_id=$1', [wo],
  )).rows[0].n).toBe(3);
});
