import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Static contracts for the four ledger-closure migrations written after the
 * 2026-11-24 variance trace.
 *
 * Each one closes a path that let stock, cash or a liability reach the ledger
 * without a document behind it — the class of defect that made the 599,999.96
 * inventory variance unattributable in the first place. The behavioural half
 * (the functions actually refusing bad input) was proved against PostgreSQL
 * before these were committed; these assertions keep the shape from silently
 * regressing in the fast suite.
 */

const TRANSFER_SQL = readFileSync(
  'supabase/migrations/20270107000000_stock_transfer_uses_source_average_cost.sql',
  'utf8',
);
const GRNI_SQL = readFileSync(
  'supabase/migrations/20270108000000_clear_grni_on_supplier_bill.sql',
  'utf8',
);
const MOVEMENT_GUARD_SQL = readFileSync(
  'supabase/migrations/20270109000000_require_source_on_stock_movements.sql',
  'utf8',
);
const SETTLEMENT_SQL = readFileSync(
  'supabase/migrations/20270110000000_payment_settlement_uses_bank_account.sql',
  'utf8',
);

describe('stock transfer values both legs at the source average cost', () => {
  it('replaces the dispatch command rather than adding a parallel one', () => {
    expect(TRANSFER_SQL).toContain(
      'create or replace function public.dispatch_stock_transfer_atomically(',
    );
    expect(TRANSFER_SQL).toContain('returns public.stock_transfers');
  });

  it('reads the source location average and uses it for the leg cost', () => {
    expect(TRANSFER_SQL).toMatch(
      /select b\.average_cost into v_source_avg[\s\S]*b\.location_id = v_transfer\.from_location_id/,
    );
    expect(TRANSFER_SQL).toMatch(
      /v_leg_cost := case\s+when v_source_avg is not null and v_source_avg > 0 then v_source_avg\s+else v_product_group\.unit_cost\s+end;/,
    );
  });

  it('posts both legs with the same cost so the pair is self-cancelling', () => {
    // transfer_out and transfer_in must both take v_leg_cost — if either took
    // v_product_group.unit_cost the two legs would differ in value and the
    // difference would land in inventory balances with no journal behind it.
    const legCosts = [...TRANSFER_SQL.matchAll(/-v_product_group\.quantity,\s*(\S+),/g)]
      .map((m) => m[1]);
    expect(legCosts.length).toBeGreaterThan(0);
    for (const cost of legCosts) expect(cost).toBe('v_leg_cost');
  });

  it('probes the source_id column type instead of assuming uuid', () => {
    expect(TRANSFER_SQL).toContain("from pg_attribute a");
    expect(TRANSFER_SQL).toMatch(/v_uuid_columns := coalesce\(v_source_id_is_uuid, true\)/);
    expect(TRANSFER_SQL).toContain('if v_uuid_columns then');
    // A helper that does not exist would only fail at execution time.
    expect(TRANSFER_SQL).not.toContain('v_uuid_columns_available');
  });
});

describe('GRNI can be cleared against the supplier bill', () => {
  it('posts DR goods received not invoiced and CR trading stock', () => {
    expect(GRNI_SQL).toContain('public.clear_grni_on_supplier_bill');
    expect(GRNI_SQL).toMatch(/'2114'\)/);
    expect(GRNI_SQL).toMatch(/'1141'\)/);
    // 2114 must be the debit: the accrual is being consumed.
    expect(GRNI_SQL).toMatch(
      /'account_id', v_grni, 'is_debit', true/,
    );
    expect(GRNI_SQL).toMatch(
      /'account_id', v_inventory, 'is_debit', false/,
    );
  });

  it('is idempotent on bill and amount', () => {
    expect(GRNI_SQL).toMatch(
      /v_key := 'grni_clear:' \|\| p_expense_id::text \|\| ':' \|\| v_amount::text/,
    );
    expect(GRNI_SQL).toContain('posting_key = v_key');
    expect(GRNI_SQL).toContain("'idempotent', true");
  });

  it('refuses a bill with no stock, and any over-clearing of the accrual', () => {
    expect(GRNI_SQL).toContain('grni-clear-no-stock');
    expect(GRNI_SQL).toContain('grni-clear-exceeds-accrual');
    expect(GRNI_SQL).toMatch(/if v_grni_balance > -v_amount then/);
  });
});

describe('stock movements must name the document that caused them', () => {
  it('replaces the insert guard trigger function', () => {
    expect(MOVEMENT_GUARD_SQL).toContain(
      'create or replace function public._ledgr_guard_stock_movement_insert()',
    );
    expect(MOVEMENT_GUARD_SQL).toContain(
      'create trigger trg_stock_movement_integrity_guard',
    );
  });

  it('requires a source on adjustments and purchases', () => {
    expect(MOVEMENT_GUARD_SQL).toContain('inventory-adjustment-source-required');
    expect(MOVEMENT_GUARD_SQL).toContain('inventory-purchase-source-required');
    expect(MOVEMENT_GUARD_SQL).toMatch(
      /new\.movement_type::text = 'purchase' and new\.source_type is null/,
    );
  });

  it('keeps a traceable reason, the R13 backfill and duplicate-source prevention', () => {
    // R13 rewrites a reasonless but sourced adjustment to name its source,
    // rather than refusing it — refusing would break callers that rely on the
    // source id as the reason.
    expect(MOVEMENT_GUARD_SQL).toContain('Stock adjustment %s, source %s');
    expect(MOVEMENT_GUARD_SQL).toContain('pg_advisory_xact_lock');
    expect(MOVEMENT_GUARD_SQL).toContain('construction-receipt-posting-command-required');
  });

  it('records opening stock once per product and location', () => {
    expect(MOVEMENT_GUARD_SQL).toContain('_ledgr_guard_opening_balance_movement');
    expect(MOVEMENT_GUARD_SQL).toContain('inventory-opening-balance-already-recorded');
    // Seeded opening stock is tagged, so it may legitimately repeat.
    expect(MOVEMENT_GUARD_SQL).toMatch(
      /new\.movement_type::text = 'opening_balance' and new\.source_type is null/,
    );
  });
});

describe('payment settlements land on the account the money actually left', () => {
  it('resolves the settlement account from the payment method', () => {
    expect(SETTLEMENT_SQL).toContain(
      'create or replace function public._ledgr_resolve_settlement_account(',
    );
    expect(SETTLEMENT_SQL).toMatch(/if v_method = 'cash' then/);
    expect(SETTLEMENT_SQL).toContain("'1125'");
    expect(SETTLEMENT_SQL).toContain("'1126'");
    expect(SETTLEMENT_SQL).toContain('a.is_bank_account');
  });

  it('repoints both settlement commands and fails loudly if they drift', () => {
    expect(SETTLEMENT_SQL).toContain("'public.record_expense_payment(jsonb, uuid)'::regprocedure");
    expect(SETTLEMENT_SQL).toContain("'public.record_invoice_payment(jsonb, uuid)'::regprocedure");
    expect(SETTLEMENT_SQL).toMatch(
      /raise exception 'record_expense_payment no longer matches the expected settlement line/,
    );
    expect(SETTLEMENT_SQL).toMatch(
      /raise exception 'record_invoice_payment no longer matches the expected settlement line/,
    );
  });

  it('leaves an explicit bank account choice alone', () => {
    expect(SETTLEMENT_SQL).toMatch(
      /v_account := nullif\(p_payment->>'bank_account_id', ''\)::uuid;\s+if v_account is not null then\s+return v_account;/,
    );
  });
});
