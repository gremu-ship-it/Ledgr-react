/**
 * Gate A — NEW-WORK journey legs (qualification probe; NOT product code).
 *
 * L1: POS held-order lifecycle. R-04 gap confirmed by measurement: zero
 *     held-order coverage existed in tests/release (51 specs) or
 *     tests/retail (12 scenarios) — `grep -rln "held_order|heldOrder"` →
 *     nothing. This leg exercises hold_pos_order_command → idempotent
 *     replay → negatives (totals/reference/foreign/anon) →
 *     list_pos_held_orders → resume_pos_held_order_command → completion via
 *     post_pos_sale with the REAL client payload builders → shift-close
 *     expiry trigger (pos_shift_expire_held_orders). Every step asserts
 *     observable database truth.
 *
 * L2: Manufacturing output → sale COGS tie. R-04 gap confirmed: the WO
 *     WIP/FG journal chain is covered by manufacturing-work-orders.test.ts,
 *     but NO spec sells WO-produced finished goods and ties the COGS
 *     recognition to the PRODUCTION cost. The FG product's purchase_price is
 *     deliberately set to 999 while its BOM production cost is 400/unit
 *     (steel 2×100 + bolt 4×50), so the measured COGS line discriminates
 *     production-cost basis (400) from purchase-price fallback (999).
 *     Any deviation is a registered finding, not a probe edit.
 *
 * Run: LEDGR_TEST_ENV=local npx vitest run --config qualification/probes/vitest.config.ts
 * Evidence: stdout tee'd to qualification/artifacts/A-03-gate-a-probes.log
 */
import { beforeAll, afterAll, test, expect, describe } from 'vitest';
import { createDatabaseFixture } from '../../tests/release/database.mjs';
import { buildPosSaleQueuePayload, calculateCartTotals } from '@/services/posService';
import { buildPosSaleRpcPayload } from '@/services/posSaleRpc';
import type { PosCartItem, PosSalePayload } from '@/types/pos';

type Row = Record<string, unknown>;
type Q = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }> };
type JournalLine = { code: string; amount: number | string; is_debit: boolean };
type RpcResult = Record<string, unknown>;
let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let q: Q;

const uid = (n: number) => `15000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ck = (n: number) => `15000000-1000-4000-8000-${String(n).padStart(12, '0')}`; // command keys
const OWNER = uid(1), MANAGER = uid(2), CASHIER = uid(3), FOREIGN = uid(9);
const M_OWNER = uid(11), M_CASHIER = uid(12);
const DAY = new Date().toISOString().slice(0, 10);

/* ── helpers (patterns copied from tests/retail/retail-scenario.test.ts) ── */
async function as(user: string | null) {
  await q.query('reset role');
  await q.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)", [user ?? '', user ? 'authenticated' : 'postgres']);
  if (user) await q.query('set role authenticated');
}
const su = () => as(null);
const rpc = <T = RpcResult>(fn: string, payload: unknown, user: string): Promise<T> =>
  (as(user).then(() => q.query(`select public.${fn}($1::jsonb) r`, [JSON.stringify(payload)])) as Promise<{ rows: { r: T }[] }>).then((r) => r.rows[0].r);
const rpcArgs = <T = RpcResult>(fnAndArgs: string, user: string, values: unknown[] = []): Promise<T> =>
  (as(user).then(() => q.query(`select ${fnAndArgs} r`, values)) as Promise<{ rows: { r: T }[] }>).then((r) => r.rows[0].r);
async function expectDenial(fn: () => Promise<unknown>, code: string, message?: RegExp) {
  let caught: { code?: string; message?: string } | undefined;
  try { await fn(); } catch (e) { caught = e as { code?: string; message?: string }; }
  if (!caught) throw new Error(`Expected denial ${code}, but the call succeeded.`);
  expect(caught.code).toBe(code);
  if (message) expect(caught.message ?? '').toMatch(message);
  return caught;
}
const n = async (sql: string, v?: unknown[]) => { await su(); return Number((await q.query(sql, v)).rows[0].n); };
const item = (p: { id: string; name: string; price: number; qty: number }): PosCartItem =>
  ({ product_id: p.id, name: p.name, quantity: p.qty, unit_price: p.price,
     line_total: Math.round(p.qty * p.price * 100) / 100, discount: null } as PosCartItem);
/** Manufacturing RPCs run as the AUTHENTICATED owner (spec pattern: commitScalar → db.asRole + commit). */
const mfgRpc = async (sql: string, values: unknown[] = []): Promise<RpcResult> => {
  const res = await db.asRole('authenticated', M_OWNER, sql, values, true) as { rows: Row[] };
  return res.rows[0] ?? {};
};
const journalLines = async (postingKeyLike: string, business: string) => { await su(); return q.query(
  `select a.code, l.amount, (l.is_debit::text = 'true' or l.is_debit::text = 't') as is_debit
     from public.journal_entries je
     join public.journal_lines l on l.journal_entry_id=je.id join public.accounts a on a.id=l.account_id
    where je.business_id=$1 and je.posting_key like $2 order by a.code, l.is_debit desc`, [business, postingKeyLike]); };

/* ── L1 state ── */
const R = { business: '', branch: '', location: '', terminal: '', shift: '', candle: '', soap: '' };
const candle = { id: '', name: 'Candle 2-Pack', price: 500, cost: 300 };
const soap = { id: '', name: 'Soap Bar', price: 1200, cost: 700 };
/* ── L2 state ── */
const M = { business: '', branch: '', location: '', terminal: '', shift: '', steel: '', bolt: '', fg: '', wo: '' };

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client as unknown as Q;

  /* ── L1 seed: retail business ── */
  await su();
  for (const [id, email, name] of [[OWNER, 'ga-owner@kwacha.mw', 'A. Owner'], [MANAGER, 'ga-mgr@kwacha.mw', 'M. Manager'], [CASHIER, 'ga-cash@kwacha.mw', 'Grace Cashier'], [FOREIGN, 'ga-foreign@other.mw', 'Foreign Owner'], [M_OWNER, 'ga-mfg@kwacha.mw', 'M. Mfg Owner'], [M_CASHIER, 'ga-mfgcash@kwacha.mw', 'M. Mfg Cashier']] as const) {
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [id, email, JSON.stringify({ full_name: name })]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, name]);
  }
  await q.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  R.business = String((await q.query("select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id", ['Gate A Retail Ltd'])).rows[0].id);
  await su();
  // mirrors fixtures.enableRetailModel (operating_models gate inside hold_pos_order_command)
  await q.query("update public.businesses set operating_models=ARRAY['RETAIL']::text[] where id=$1", [R.business]);
  R.branch = String((await q.query('insert into public.branches(business_id,name,code) values($1,$2,$3) returning id', [R.business, 'Shop A', 'GA-SA'])).rows[0].id);
  R.location = String((await q.query('insert into public.inventory_locations(business_id,name,is_default,branch_id) values($1,$2,true,$3) returning id', [R.business, 'Shop A Stock', R.branch])).rows[0].id);
  await q.query("insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,'manager',true,null)", [R.business, MANAGER]);
  await q.query("insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,'cashier',true,$3)", [R.business, CASHIER, R.branch]);
  candle.id = String((await q.query("insert into public.products(business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code) values($1,$2,$3,$4,$5,'MWK','product',true,'none','none') returning id", [R.business, candle.name, 'GA-CANDLE', candle.price, candle.cost])).rows[0].id);
  soap.id = String((await q.query("insert into public.products(business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code) values($1,$2,$3,$4,$5,'MWK','product',true,'none','none') returning id", [R.business, soap.name, 'GA-SOAP', soap.price, soap.cost])).rows[0].id);
  for (const [pid, qty, cost] of [[candle.id, 100, candle.cost], [soap.id, 50, soap.cost]] as const) {
    await q.query("insert into public.stock_movements(business_id,product_id,location_id,movement_type,movement_date,quantity,unit_cost,source_type,source_id,reference,notes) values($1,$2,$3,'opening_balance',$4,$5,$6,'manual',gen_random_uuid(),$7,'Gate A probe opening stock')",
      [R.business, pid, R.location, DAY, qty, cost, `GA-OPEN-${pid.slice(0, 4)}`]);
  }
  R.terminal = String((await q.query("insert into public.pos_terminals(business_id,name,branch_id,code) values($1,$2,$3,'GA-TILL-1') returning id", [R.business, 'Till 1', R.branch])).rows[0].id);

  /* ── L2 seed: manufacturing business (retail model ALSO on, to sell the FG) ── */
  await q.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [M_OWNER]);
  M.business = String((await q.query("select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id", ['Gate A Manufacturing Ltd'])).rows[0].id);
  await su();
  // Manufacturing entitlement is enforced from businesses.plan_tier via effective_plan_tier()
  // (20261219000000_manufacturing_entitlement_and_partner_projection.sql).
  // The fixture's service_role role has bypassrls but NO table UPDATE grant (bootstrap.sql
  // line 15: "Do NOT grant application roles ... defaults"), so the sanctioned route is a
  // superuser-context write while the auth claim reads service_role — exactly the pattern
  // manufacturing-bom.test.ts:26-30 uses (plain db.client update after seedFixture, which
  // leaves the claim at 'service_role' per fixtures.ts:103). No product code is edited.
  await q.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [M_OWNER]);
  await q.query("update public.businesses set plan_tier='enterprise', plan_expires_at='2099-01-01+00' where id=$1", [M.business]);
  const tier = (await q.query('select plan_tier, plan_expires_at from public.businesses where id=$1', [M.business])).rows[0];
  console.log(`[seed] mfg plan: tier=${tier.plan_tier} expires=${tier.plan_expires_at}`);
  await su();
  await q.query("update public.businesses set operating_models=ARRAY['MANUFACTURING','RETAIL']::text[] where id=$1", [M.business]);
  M.branch = String((await q.query('insert into public.branches(business_id,name,code) values($1,$2,$3) returning id', [M.business, 'Plant 1', 'GA-P1'])).rows[0].id);
  M.location = String((await q.query('insert into public.inventory_locations(business_id,name,is_default,branch_id) values($1,$2,true,$3) returning id', [M.business, 'Plant Store', M.branch])).rows[0].id);
  await q.query("insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,'cashier',true,$3)", [M.business, M_CASHIER, M.branch]);
  M.terminal = String((await q.query("insert into public.pos_terminals(business_id,name,branch_id,code) values($1,$2,$3,'GA-PTILL') returning id", [M.business, 'Plant Till', M.branch])).rows[0].id);
  const mkProduct = async (name: string, sku: string, type: string, sale: number, purchase: number) =>
    String((await q.query("insert into public.products(business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code) values($1,$2,$3,$4,$5,'MWK',$6,true,'none','none') returning id", [M.business, name, sku, sale, purchase, type])).rows[0].id);
  M.steel = await mkProduct('Steel Bar', 'GA-STEEL', 'raw_material', 0, 100);
  M.bolt = await mkProduct('Bolt Pack', 'GA-BOLT', 'raw_material', 0, 50);
  // FG purchase_price deliberately 999 ≠ production cost 400 — discriminates the cost basis
  M.fg = await mkProduct('Widget Assembly', 'GA-FG', 'finished_good', 1000, 999);
  for (const [pid, qty, cost] of [[M.steel, 100, 100], [M.bolt, 100, 50]] as const) {
    await q.query("insert into public.stock_movements(business_id,product_id,location_id,movement_type,movement_date,quantity,unit_cost,source_type,source_id,reference,notes) values($1,$2,$3,'opening_balance',$4,$5,$6,'manual',gen_random_uuid(),$7,'Gate A mfg opening stock')",
      [M.business, pid, M.location, DAY, qty, cost, `GA-MFG-OPEN-${pid.slice(0, 4)}`]);
  }
  await mfgRpc('select public.provision_manufacturing_coa_accounts($1)', [M.business]);
  console.log(`[seed] retail business=${R.business} mfg business=${M.business} fixture PG=${db.version}`);
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

/* ════════════════════════ L1 — POS held-order lifecycle ════════════════════════ */
describe('Gate A.1 / L1 — POS held-order lifecycle (R-04 gap)', () => {
  let heldId = '';

  test('L1.1 open shift, then hold an order — row lands held; stock & journals untouched', async () => {
    const opened = await rpc('open_pos_shift_command', { business_id: R.business, terminal_id: R.terminal, command_key: 'ga-open-1', opening_cash: 10000 }, CASHIER);
    expect(opened.result).toBe('open');
    R.shift = String(opened.shift_id);
    const jBefore = await n('select count(*) n from public.journal_entries where business_id=$1', [R.business]);
    const sBefore = await n('select coalesce(sum(quantity_on_hand),0) n from public.inventory_balances where business_id=$1', [R.business]);
    const cart = [item({ id: candle.id, name: candle.name, price: candle.price, qty: 2 })]; // 2×500 = 1000
    const held = await rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [
      R.business, R.shift,
      { command_key: ck(1), cart_items: cart, subtotal: 1000, discount_amount: 0, total_amount: 1000, reference_note: 'Gate A held order 1' },
    ]);
    heldId = String(held.id);
    expect(heldId).toBeTruthy();
    const row = (await su().then(() => q.query('select status, cashier_id, subtotal, total_amount, reference_note from public.pos_held_orders where id=$1', [heldId]))).rows[0];
    console.log(`[L1.1] held row status=${row.status} cashier=${row.cashier_id === CASHIER} subtotal=${row.subtotal} total=${row.total_amount} note="${row.reference_note}"`);
    expect(row.status).toBe('held');
    expect(row.cashier_id).toBe(CASHIER);
    expect(Number(row.total_amount)).toBe(1000);
    // holding moves NOTHING: no journals, no stock change
    expect(await n('select count(*) n from public.journal_entries where business_id=$1', [R.business])).toBe(jBefore);
    expect(await n('select coalesce(sum(quantity_on_hand),0) n from public.inventory_balances where business_id=$1', [R.business])).toBe(sBefore);
  });

  test('L1.2 idempotent replay — same command_key/shift/cashier returns the same row', async () => {
    const again = await rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [
      R.business, R.shift,
      { command_key: ck(1), cart_items: [item({ id: candle.id, name: candle.name, price: candle.price, qty: 2 })], subtotal: 1000, discount_amount: 0, total_amount: 1000, reference_note: 'Gate A held order 1' },
    ]);
    expect(String(again.id)).toBe(heldId);
    expect(await n('select count(*) n from public.pos_held_orders where business_id=$1', [R.business])).toBe(1);
  });

  test('L1.3 negatives — bad totals 22023, missing reference 22023, foreign user 42501, anon revoked', async () => {
    const base = { command_key: ck(2), cart_items: [item({ id: soap.id, name: soap.name, price: soap.price, qty: 1 })], subtotal: 1200, discount_amount: 0 };
    await expectDenial(() => rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [R.business, R.shift, { ...base, total_amount: 1199, reference_note: 'bad totals' }]), '22023');
    await expectDenial(() => rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [R.business, R.shift, { ...base, total_amount: 1200, reference_note: '' }]), '22023');
    await expectDenial(() => rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [R.business, R.shift, { ...base, total_amount: 1200 }]), '22023'); // reference_note omitted entirely
    await expectDenial(() => rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', FOREIGN, [R.business, R.shift, { ...base, total_amount: 1200, reference_note: 'foreign hold' }]), '42501');
    // anon: function revoked from anon → permission denied
    let anonCode = '';
    try {
      await db.asRole('anon', '', `select public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)`, [R.business, R.shift, { command_key: ck(3), cart_items: [], subtotal: 0, discount_amount: 0, total_amount: 0, reference_note: 'anon' }]);
    } catch (e) { anonCode = (e as { code?: string }).code ?? 'unknown'; }
    console.log(`[L1.3] anon hold denied with SQLSTATE=${anonCode}`);
    expect(anonCode).toBeTruthy();
    expect(anonCode).not.toBe('ok');
  });

  test('L1.4 list shows the held order on its shift; FOREIGN cannot list', async () => {
    const listed = await rpcArgs('public.list_pos_held_orders($1::uuid,$2::boolean)', CASHIER, [R.shift, false]);
    const text = JSON.stringify(listed);
    console.log(`[L1.4] list contains held order: ${text.includes(heldId)}`);
    expect(text).toContain(heldId);
    await expectDenial(() => rpcArgs('public.list_pos_held_orders($1::uuid,$2::boolean)', FOREIGN, [R.shift, false]), '42501');
  });

  test('L1.5 resume — CASHIER resumes (status resumed); FOREIGN refused 42501', async () => {
    const resumed = await rpcArgs('public.resume_pos_held_order_command($1::uuid,$2::uuid)', CASHIER, [heldId, R.shift]);
    console.log(`[L1.5] resume returned keys=${Object.keys(resumed ?? {}).slice(0, 6).join(',')}`);
    const row = (await su().then(() => q.query('select status, resumed_by from public.pos_held_orders where id=$1', [heldId]))).rows[0];
    expect(row.status).toBe('resumed');
    expect(row.resumed_by).toBe(CASHIER);
    await expectDenial(() => rpcArgs('public.resume_pos_held_order_command($1::uuid,$2::uuid)', FOREIGN, [heldId, R.shift]), '42501');
  });

  test('L1.6 completion — sale of the resumed cart posts paid invoice, stock −2, COGS at unit cost', async () => {
    const items = [item({ id: candle.id, name: candle.name, price: candle.price, qty: 2 })];
    const totals = calculateCartTotals(items);
    const payload: PosSalePayload = {
      businessId: R.business, branchId: R.branch, shiftId: R.shift, cashierId: CASHIER, cashierName: 'Grace Cashier',
      customerName: 'Walk-in Customer', customerId: null, items, totals, orderDiscount: null, discountOverrideToken: null,
      payments: [{ payment_method: 'cash', amount: 1000 }], totalPaid: 1000, changeGiven: 0, isCreditSale: false, notes: 'Gate A held-order completion',
    } as unknown as PosSalePayload;
    const clientKey = ck(9);
    const queuePayload = buildPosSaleQueuePayload(payload, { clientKey, receiptNumber: 'GA-HELD-1' });
    const rpcPayload = buildPosSaleRpcPayload(queuePayload, R.business, clientKey);
    const r = await rpc('post_pos_sale_plan_gated', rpcPayload, CASHIER);
    const invId = String(r.id);
    expect(r.idempotent).toBe(false);
    const inv = (await su().then(() => q.query('select status, total_amount, journal_entry_id from public.invoices where id=$1', [invId]))).rows[0];
    expect(inv.status).toBe('paid');
    expect(Number(inv.total_amount)).toBe(1000);
    expect(inv.journal_entry_id).toBeTruthy();
    const stock = await n('select coalesce(sum(quantity_on_hand),0) n from public.inventory_balances where product_id=$1', [candle.id]);
    expect(stock).toBe(98); // 100 − 2
    const cogs = await journalLines(`invoice:${invId}:cogs`, R.business);
    console.log(`[L1.6] COGS lines=${JSON.stringify(cogs.rows)}`);
    expect(cogs.rows.map((l) => { const line = l as unknown as JournalLine; return [line.code, Number(line.amount), line.is_debit]; }).sort()).toEqual([['1141', 600, false], ['5100', 600, true]]); // 2×300 cost
    const heldRow = (await su().then(() => q.query('select status from public.pos_held_orders where id=$1', [heldId]))).rows[0];
    console.log(`[L1.6] held-order row status after completion=${heldRow.status} (recorded; sale path has no held linkage)`);
  });

  test('L1.7 expiry — a still-held order is expired by the shift-close trigger', async () => {
    const held2 = await rpcArgs('public.hold_pos_order_command($1::uuid,$2::uuid,$3::jsonb)', CASHIER, [
      R.business, R.shift,
      { command_key: ck(4), cart_items: [item({ id: soap.id, name: soap.name, price: soap.price, qty: 1 })], subtotal: 1200, discount_amount: 0, total_amount: 1200, reference_note: 'Gate A held order 2 (to expire)' },
    ]);
    const held2Id = String(held2.id);
    const s = (await su().then(() => q.query('select expected_cash from public.pos_shifts where id=$1', [R.shift]))).rows[0];
    const closed = await rpc('close_pos_shift_command', { shift_id: R.shift, command_key: 'ga-close-1', closing_cash: Number(s.expected_cash) }, CASHIER);
    console.log(`[L1.7] shift close result=${closed?.result ?? JSON.stringify(closed).slice(0, 80)}`);
    const row = (await su().then(() => q.query('select status from public.pos_held_orders where id=$1', [held2Id]))).rows[0];
    console.log(`[L1.7] held order #2 status after shift close=${row.status} (recorded)`);
    expect(row.status).not.toBe('held'); // trigger pos_shift_expire_held_orders must have acted
  });
});

/* ═══════════════ L2 — Manufacturing output → sale COGS at production cost ═══════════════ */
describe('Gate A.1 / L2 — MFG output → sale COGS tie (R-04 gap)', () => {
  test('L2.1 BOM→WO→release→complete: implicit backflush, FG +10, WIP/RM/FG journals balanced', async () => {
    await su();
    // BOM: FG ← steel×2 (@100) + bolt×4 (@50) → production cost 400/unit
    const bom = String((await q.query("insert into public.manufacturing_boms(business_id,product_id,version,status,created_by) values($1,$2,1,'draft',$3) returning id", [M.business, M.fg, M_OWNER])).rows[0].id);
    for (const [comp, qty] of [[M.steel, 2], [M.bolt, 4]] as const) {
      await q.query("insert into public.manufacturing_bom_lines(bom_id,component_product_id,quantity,unit_of_measure,scrap_pct) values($1,$2,$3,'pcs',0)", [bom, comp, qty]);
    }
    await mfgRpc('select public.manufacturing_bom_activate($1)', [bom]);
    M.wo = String((await mfgRpc('select public.manufacturing_wo_create($1,$2,$3,null,null,null,null,null) as r', [M.business, M.fg, 10])).r);
    await mfgRpc('select public.manufacturing_wo_release($1)', [M.wo]);
    // probe-side guard (not a product edit): pre-seed the FG balance row so the WO's
    // completion-time negative-on-hand check (chk_inventory_balances_on_hand_nonneg)
    // sees 0 on hand instead of a missing row — same end-state as a physical count.
    // (quantity_reserved is NOT NULL in base_schema line 2187.)
    await q.query("insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values($1,$2,$3,0,0,0) on conflict (business_id,product_id,location_id) do nothing", [M.business, M.fg, M.location]);
    await mfgRpc('select public.manufacturing_wo_complete($1)', [M.wo]); // implicit backflush of planned qty 10
    const wo = (await q.query('select status, completed_quantity from public.manufacturing_work_orders where id=$1', [M.wo])).rows[0];
    expect(wo.status).toBe('completed');
    expect(Number(wo.completed_quantity)).toBe(10);
    const bal = (pid: string) => n('select coalesce(sum(quantity_on_hand),0) n from public.inventory_balances where product_id=$1', [pid]);
    console.log(`[L2.1] stock after complete: FG=${await bal(M.fg)} steel=${await bal(M.steel)} bolt=${await bal(M.bolt)}`);
    expect(await bal(M.fg)).toBe(10);
    expect(await bal(M.steel)).toBe(80); // 100 − 2×10
    expect(await bal(M.bolt)).toBe(60); // 100 − 4×10
    const fgAvg = (await q.query('select average_cost from public.inventory_balances where product_id=$1', [M.fg])).rows[0];
    console.log(`[L2.1] FG inventory_balances.average_cost after completion=${fgAvg?.average_cost} (cost basis evidence)`);
    // journals: WIP↔RM then FG↔WIP, balanced, posted, scoped to this WO
    const unb = await n(`select count(*) n from (
        select je.id from public.journal_entries je
          join public.journal_lines jl on jl.journal_entry_id=je.id
         where je.business_id=$1 and je.source_type='manufacturing_work_order' and je.source_id::text=$2
         group by je.id having abs(sum(case when jl.is_debit then jl.amount_base else -jl.amount_base end)) > 0.005) x`, [M.business, M.wo]);
    expect(unb).toBe(0);
    const posted = await n(`select count(*) n from public.journal_entries where business_id=$1 and source_type='manufacturing_work_order' and source_id::text=$2 and status='posted'`, [M.business, M.wo]);
    expect(posted).toBe(2);
  });

  test('L2.2 sell 1 FG unit — COGS recognized at PRODUCTION cost 400, not purchase price 999', async () => {
    const opened = await rpc('open_pos_shift_command', { business_id: M.business, terminal_id: M.terminal, command_key: 'ga-mfg-open-1', opening_cash: 5000 }, M_CASHIER);
    expect(opened.result).toBe('open');
    M.shift = String(opened.shift_id);
    const items = [item({ id: M.fg, name: 'Widget Assembly', price: 1000, qty: 1 })];
    const totals = calculateCartTotals(items);
    const payload: PosSalePayload = {
      businessId: M.business, branchId: M.branch, shiftId: M.shift, cashierId: M_CASHIER, cashierName: 'M. Mfg Cashier',
      customerName: 'Walk-in Customer', customerId: null, items, totals, orderDiscount: null, discountOverrideToken: null,
      payments: [{ payment_method: 'cash', amount: 1000 }], totalPaid: 1000, changeGiven: 0, isCreditSale: false, notes: 'Gate A mfg COGS tie',
    } as unknown as PosSalePayload;
    const clientKey = ck(10);
    const queuePayload = buildPosSaleQueuePayload(payload, { clientKey, receiptNumber: 'GA-MFG-1' });
    const rpcPayload = buildPosSaleRpcPayload(queuePayload, M.business, clientKey);
    const r = await rpc('post_pos_sale_plan_gated', rpcPayload, M_CASHIER);
    const invId = String(r.id);
    expect(r.idempotent).toBe(false);
    const fgLeft = Number((await su().then(() => q.query('select coalesce(sum(quantity_on_hand),0) n from public.inventory_balances where product_id=$1', [M.fg]))).rows[0].n);
    expect(fgLeft).toBe(9); // 10 − 1
    const cogs = await journalLines(`invoice:${invId}:cogs`, M.business);
    const cogsDebit = cogs.rows.find((l) => (l as unknown as JournalLine).is_debit) as JournalLine | undefined;
    console.log(`[L2.2] COGS lines=${JSON.stringify(cogs.rows)} — measured COGS=${cogsDebit?.amount} (production cost=400, purchase-price fallback=999)`);
    expect(cogs.rows.length).toBeGreaterThan(0); // COGS recognized at all
    expect(Number(cogsDebit?.amount)).toBe(400); // ← the R-04 tie: production cost, not 999
    // inventory side of the COGS entry credits the FG stock account
    expect(cogs.rows.map((l) => { const line = l as unknown as JournalLine; return [line.code, Number(line.amount), line.is_debit]; }).sort()).toEqual([['1141', 400, false], ['5100', 400, true]]);
  });

  test('L2.3 cancel-path negative — a second WO cancelled after release posts no completion journals', async () => {
    await su();
    const bom = String((await q.query("insert into public.manufacturing_boms(business_id,product_id,version,status,created_by) values($1,$2,2,'draft',$3) returning id", [M.business, M.fg, M_OWNER])).rows[0].id);
    await q.query("insert into public.manufacturing_bom_lines(bom_id,component_product_id,quantity,unit_of_measure,scrap_pct) values($1,$2,1,'pcs',0)", [bom, M.bolt]);
    await mfgRpc('select public.manufacturing_bom_activate($1)', [bom]);
    const wo2 = String((await mfgRpc('select public.manufacturing_wo_create($1,$2,$3,null,null,null,null,null) as r', [M.business, M.fg, 5])).r);
    await mfgRpc('select public.manufacturing_wo_release($1)', [wo2]);
    await mfgRpc('select public.manufacturing_wo_cancel($1)', [wo2]); // single-arg signature (spec call site)
    const j = await n(`select count(*) n from public.journal_entries where business_id=$1 and source_type='manufacturing_work_order' and source_id::text=$2`, [M.business, wo2]);
    const status = (await q.query('select status from public.manufacturing_work_orders where id=$1', [wo2])).rows[0].status;
    console.log(`[L2.3] cancelled WO status=${status} journals=${j}`);
    expect(status).toBe('cancelled');
    expect(j).toBe(0);
  });
});