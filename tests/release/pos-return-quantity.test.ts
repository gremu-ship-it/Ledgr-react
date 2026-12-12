/**
 * POS historical-return quantity and cost-basis equivalence probe.
 *
 * The cashier opens the register and posts the original sale through the
 * canonical terminal command. An authenticated admin then invokes the return
 * command directly, which is the correction command's direct authorization
 * tier. One probe deliberately asks to return two units from a one-unit
 * invoice line and asserts SQLSTATE 22023 plus zero downstream writes; the
 * other proves a valid restock is valued at the original outbound movement,
 * not a subsequently changed product purchase price.
 *
 * This is local synthetic evidence only: embedded PostgreSQL full migration
 * replay, no browser/HTTP layer and no customer data.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { enableRetailModel, identities, saleFixture, seedFixture } from './fixtures';
import { Blocked, ObservedFailure, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('pos-return-quantity');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'POS return command',
  source: 'supabase/migrations/20261210000001_pos_return_command.sql; supabase/migrations/20260928000002_r07_correction_commands.sql; supabase/migrations/20261014000001_live_uuid_shape_pos_commands.sql',
  layer: 'Isolated PostgreSQL 17 full migration replay; synthetic retail tenant; original sale as authenticated cashier and return attempt as authenticated admin; observer reads after commit/rolled-back denial.',
});

type C = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let orgs: Awaited<ReturnType<typeof seedFixture>>;
let replayError = '';
let seedError = '';

beforeAll(async () => {
  try { db = await createDatabaseFixture(); }
  catch (error) {
    replayError = String((error as Error).message).startsWith('Migration ')
      ? String((error as Error).message)
      : safeError(error);
    return;
  }
  try {
    orgs = await seedFixture(db.client);
    await enableRetailModel(db.client, orgs, 'growth');
  } catch (error) {
    seedError = safeError(error);
  }
});
afterAll(async () => { if (db) await db.cleanup(); });

function ready() {
  if (!db) throw new Blocked(`Database bootstrap/replay unavailable: ${replayError}`);
  if (!orgs) throw new Blocked(`Synthetic fixture setup unavailable: ${seedError}`);
}

async function snapshot(invoiceId: string) {
  const row = (await db.client.query(`
    select
      (select count(*)::int from public.pos_returns
        where business_id=$1 and invoice_id=$2) as returns_count,
      (select count(*)::int from public.pos_return_lines rl
        join public.pos_returns pr on pr.id=rl.return_id
        where pr.business_id=$1 and pr.invoice_id=$2) as return_lines_count,
      (select count(*)::int from public.pos_corrections
        where business_id=$1 and document_id=$2) as corrections_count,
      (select count(*)::int from public.stock_movements where business_id=$1) as stock_movements_count,
      (select count(*)::int from public.journal_entries where business_id=$1) as journals_count,
      (select count(*)::int from public.journal_lines jl
        join public.journal_entries je on je.id=jl.journal_entry_id
        where je.business_id=$1) as journal_lines_count,
      (select count(*)::int from public.invoice_payments where business_id=$1 and invoice_id=$2) as payments_count
  `, [orgs.A.business, invoiceId])).rows[0];
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

test(meta(
  'POS.RETURN.LINE-OVERRETURN',
  'A request to return more than a sold invoice-line quantity is refused with SQLSTATE 22023 before the correction delegate; pos_returns, line audit, correction, stock, journal and payment counts are unchanged.',
), async () => {
  ready();
  let saleId = '';
  let shiftId = '';
  let invoiceLineId = '';

  await db.commitAsRole('authenticated', identities.A_cashier.id, async (c: C) => {
    const opened = (await c.query('select public.open_pos_shift_command($1::jsonb) r', [JSON.stringify({
      business_id: orgs.A.business,
      terminal_id: orgs.A.terminal,
      command_key: 'r13-pos-return-over-open',
      opening_cash: 100000,
    })])).rows[0].r as Record<string, unknown>;
    shiftId = String(opened.shift_id);

    const payload = saleFixture(orgs.A, 9501) as Record<string, unknown>;
    payload.terminal_id = orgs.A.terminal;
    // The POS-return command deliberately requires a completed sales invoice
    // (`invoice_type='invoice'`); the generic sale fixture uses the legacy
    // display label `sales`, so set the command's canonical document shape.
    (payload.invoice as Record<string, unknown>).invoice_type = 'invoice';
    delete payload.shift_id; // server resolves the cashier's open terminal shift.
    const sale = (await c.query('select public.post_pos_sale_plan_gated($1::jsonb) r', [JSON.stringify(payload)])).rows[0].r as Record<string, unknown>;
    saleId = String(sale.id);
    invoiceLineId = String((await c.query(
      'select id from public.invoice_lines where business_id=$1 and invoice_id=$2 order by line_number limit 1',
      [orgs.A.business, saleId],
    )).rows[0].id);
  });

  const before = await snapshot(saleId);
  let caught: { code?: string; message?: string } | undefined;
  await db.asRole('authenticated', identities.A_admin.id, async (c: C) => {
    await c.query('savepoint pos_line_overreturn');
    try {
      await c.query('select public.process_pos_return_command($1::jsonb)', [JSON.stringify({
        business_id: orgs.A.business,
        invoice_id: saleId,
        shift_id: shiftId,
        command_key: 'r13-pos-return-over-line',
        refund_method: 'cash',
        reason: 'R13 quantity boundary',
        lines: [{ invoice_line_id: invoiceLineId, quantity: 2, restock: true, reason: 'R13 quantity boundary' }],
      })]);
    } catch (error) {
      caught = error as { code?: string; message?: string };
    }
    await c.query('rollback to savepoint pos_line_overreturn');
  });
  const after = await snapshot(saleId);

  if (!caught) {
    throw new ObservedFailure('The POS per-line over-return completed; SQLSTATE 22023 and zero writes were required.');
  }
  expect(caught.code).toBe('22023');
  expect(caught.message).toMatch(/exceeds the quantity remaining/i);
  expect(after).toEqual(before);
});

test(meta(
  'POS.RETURN.ORIGINAL-ISSUE-COST',
  'A valid POS return restocks at the original outbound stock-movement unit cost, even after the catalog purchase price changes; it does not value the return at the current product price.',
), async () => {
  ready();
  let saleId = '';
  let shiftId = '';
  let invoiceLineId = '';
  const commandKey = 'r13-pos-return-original-cost';

  // Use fixture business B so this independent probe does not reuse A's open
  // register created by the quantity-boundary case above.
  await db.commitAsRole('authenticated', identities.B_cashier.id, async (c: C) => {
    const opened = (await c.query('select public.open_pos_shift_command($1::jsonb) r', [JSON.stringify({
      business_id: orgs.B.business,
      terminal_id: orgs.B.terminal,
      command_key: 'r13-pos-return-cost-open',
      opening_cash: 100000,
    })])).rows[0].r as Record<string, unknown>;
    shiftId = String(opened.shift_id);

    const payload = saleFixture(orgs.B, 9502) as Record<string, unknown>;
    payload.terminal_id = orgs.B.terminal;
    (payload.invoice as Record<string, unknown>).invoice_type = 'invoice';
    delete payload.shift_id;
    const sale = (await c.query('select public.post_pos_sale_plan_gated($1::jsonb) r', [JSON.stringify(payload)])).rows[0].r as Record<string, unknown>;
    saleId = String(sale.id);
    invoiceLineId = String((await c.query(
      'select id from public.invoice_lines where business_id=$1 and invoice_id=$2 order by line_number limit 1',
      [orgs.B.business, saleId],
    )).rows[0].id);
  });

  const postedShape = (await db.client.query(
    'select status::text status, invoice_type::text invoice_type, pos_shift_id::text pos_shift_id from public.invoices where id=$1',
    [saleId],
  )).rows[0];
  if (postedShape.status !== 'paid' || postedShape.invoice_type !== 'invoice' || String(postedShape.pos_shift_id) !== shiftId) {
    throw new ObservedFailure(`Synthetic POS sale did not reach a returnable shape: ${JSON.stringify(postedShape)}`);
  }
  const originalCost = Number((await db.client.query(
    `select unit_cost::numeric unit_cost from public.stock_movements
      where business_id=$1 and source_type='invoice' and source_id::text=$2::text and product_id=$3
      order by created_at desc, id desc limit 1`,
    [orgs.B.business, saleId, orgs.B.product],
  )).rows[0].unit_cost);
  await db.client.query('update public.products set purchase_price=1234 where id=$1', [orgs.B.product]);

  let response: Record<string, unknown> | undefined;
  try {
    await db.commitAsRole('authenticated', identities.B_admin.id, async (c: C) => {
      response = (await c.query('select public.process_pos_return_command($1::jsonb) r', [JSON.stringify({
        business_id: orgs.B.business,
        invoice_id: saleId,
        shift_id: shiftId,
        command_key: commandKey,
        refund_method: 'cash',
        reason: 'R13 original-cost boundary',
        lines: [{ invoice_line_id: invoiceLineId, quantity: 1, restock: true, reason: 'R13 original-cost boundary' }],
      })])).rows[0].r as Record<string, unknown>;
    });
  } catch (error) {
    const e = error as { code?: string; message?: string };
    throw new ObservedFailure(`Valid POS return failed: ${e.code ?? 'no SQLSTATE'} ${e.message ?? 'no message'}`);
  }
  // The later UUID-shape migration normalises pos_refund.source_id to the
  // invoice UUID; the command key is retained in the correction/audit records.
  const returned = (await db.client.query(
    `select unit_cost::numeric unit_cost from public.stock_movements
      where business_id=$1 and source_type='pos_refund' and source_id::text=$2::text and product_id=$3
      order by created_at desc, id desc limit 1`,
    [orgs.B.business, saleId, orgs.B.product],
  )).rows[0];
  const returnedCost = Number(returned?.unit_cost);
  if (response?.idempotent !== false || originalCost !== 900 || !returned || returnedCost !== originalCost) {
    throw new ObservedFailure(`POS return cost mismatch: ${JSON.stringify({ response, originalCost, returnedCost, returned: returned ?? null })}`);
  }
});
