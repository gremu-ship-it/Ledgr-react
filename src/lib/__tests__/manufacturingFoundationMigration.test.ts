import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';

const sql = readFileSync(
  'supabase/migrations/20261103000000_manufacturing_foundation.sql',
  'utf8',
);
const CONSTRUCTION_SQL = readFileSync(
  'supabase/migrations/20261027000000_construction_operating_model_defaults.sql',
  'utf8',
);

/**
 * Static contract for the Manufacturing Phase A migration.
 *
 * These assertions guard the shape of the migration in the fast suite; the
 * behaviour they describe (constraints enforced, stores and grants created,
 * first-free WIP account code) is proved against a real PostgreSQL in
 * tests/release/manufacturing-provisioning.test.ts.
 */
describe('manufacturing foundation migration contract', () => {
  it('uses the next available timestamp after the latest migration', () => {
    const files = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
    const versions = files.map((f) => f.split('_')[0]);
    const latest = versions[versions.length - 1];
    // Later manufacturing phases extend the migration head. Phase D dashboard
    // reporting follows the Phase C work-order migrations; construction site
    // lifecycle, trial-balance and bank-reconciliation migrations follow, then
    // the additive trial-balance date-cast correction and Phase 5B-2a execution
    // migration, then construction procurement links and Phase 5B-3a MRP. Phase
    // 7B adds the current POS server-reporting migration. Later migrations add
    // POS register/shift, return, and Phase 6E-3 workflows; Partner Portal 6F-1/6F-2;
    // AI diagnostics and financial summaries; payroll leave/reversal; and public
    // grant hardening, followed by the employee-audit resource-id type fix,
    // supervisor financial reads, the journal reversal command, stock-transfer
    // UUID source-id repair, cross-domain casting/reversal hardening, its
    // forward repair restoring the contained inventory-backfill contract, the
    // supervisor transaction-visibility restatement, the subscription lease
    // engine, manufacturing costing, and the healthcare clinic foundation.
    // 20270105000000 restores the manufacturing dashboard capability contract
    // after reconciling the production-only 20261125161314 hotfix; 20270106000000
    // adds payroll branch attribution. 20270127000000 restores the stock-transfer
    // dispatch closing UPDATE after 20270107000000 wrote to a dispatched_by column
    // that stock_transfers has never had. 20270128000150/000200 stage the round-5
    // production hardening (audit_log ip_address nullable; protective-trigger
    // adoption) for PRs #393/#394; 20270129000000 adds the DEF-10a prescription
    // safety guard; 20270130000000 links insurance providers to their AR customer
    // contact (HEALTH-004 Tier-1); 20270201000000 adds the journal document-control
    // eligibility RPC; 20270202000000 bounds manufacturing material returns by
    // net consumed quantity (MFG-001); 20270203000000 adds the invoice-payment
    // reversal-link guard and active-payment reader foundation;
    // 20270204000000 closes anon/PUBLIC on business_members, v_asset_register and
    // v_reorder_alerts, removes the signed-in write path through
    // business_members, and makes all three view invokers.
    // Keep the migration head list below aligned with both lines.
    expect([
      '20261224000003',
      '20261103000000',
      '20261104000000',
      '20261105000001',
      '20261105000002',
      '20261106000000',
      '20261107000000',
      '20261108000000',
      '20261109000000',
      '20261110000001',
      '20261110000002',
      '20261115000000',
      '20261116000000',
      '20261120000000',
      '20261120000001',
      '20261120000002',
      '20261122000000',
      '20261123000000',
      '20261124000000',
      '20261125000000',
      '20261201000000',
      '20261202000000',
      '20261203000000',
      '20261204000000',
      '20261205000000',
      '20261206000000',
      '20261207000000',
      '20261208000000',
      '20261209000000',
      '20261210000000',
      '20261210000001',
      '20261211000000',
      '20261212000000',
      '20261213000000',
      '20261214000000',
      '20261215000000',
      '20261216000000',
      '20261217000000',
      '20261218000000',
      '20261219000000',
      '20261220000000',
      '20261221000000',
      '20261222000000',
      '20261224000001',
      '20261224000002',
      '20261224000003',
      '20261224000004',
      '20261224000005',
      '20261225000000',
      '20261225000001',
      '20261225000002',
      '20261226000000',
      '20261227000000',
      '20261228000000',
      '20261229000000',
      '20261230000000',
      '20261231000000',
      '20270102000000',
      '20270103000000',
      '20270104000000',
      '20270105000000',
      '20270106000000',
      '20270107000000',
      '20270108000000',
      '20270109000000',
      '20270110000000',
      '20270111000000',
      '20270112000000',
      '20270113000000',
      '20270114000000',
      '20270115000000',
      '20270116000000',
      '20270117000000',
      '20270118000000',
      '20270119000000',
      '20270120000000',
      '20270121000000',
      '20270122000000',
      '20270123000000',
      '20270124000000',
      '20270125000000',
      '20270126000000',
      '20270127000000',
      '20270128000150',
      '20270128000200',
      '20270129000000',
      '20270130000000',
      '20270201000000',
      '20270202000000',
      '20270203000000',
      '20270204000000',
      '20270205000000',
      '20270206000000',
      // Each migration added above the recorded head extends this list.
      '20270207000000',
      '20270207000001',
      '20270208000000',
      '20270209000000',
      // Void journal resolution: the sale and receipt are resolved by ledger
      // signature, because save_quick_sale tags both 'invoice'.
      '20270210000001',
      // Supplier-bill correction (PR 4): the non-POS expenditure void command
      // and its read-only eligibility gate.
      '20270210000000',
      // Payment reversal: the first step in correcting a paid invoice, on the
      // #402 reversal-link foundation.
      '20270212000000',
      // CORE-007: the three correction commands write audit_log.resource_id
      // without a text cast, so they work where the column is uuid (production)
      // and where it is text (this schema).
      '20270213000000',
      // Production generates invoices.amount_due, so reverse_invoice_payment and
      // settle_insurance_claim stop assigning it (SQLSTATE 428C9).
      '20270214000000',
      // Void after reversal: the gate counts active payments only, and the
      // resolver stops treating a reversal's mirror (and the settlement it
      // mirrors) as a sale or a receipt. Header-only void for a paid invoice
      // whose payments are all reversed.
      '20270215000000',
      // The shared cash-account rule, and one live entry per role: the supplier
      // bill's purchase and settlement stop resolving through LIMIT 1 over a
      // filter that admitted reversed originals.
      '20270216000000',
      // CORE-010: post_pay_run derived the journal header with MIN() over a
      // uuid column, which PostgreSQL has no aggregate for — every payroll
      // posting raised 42883. Re-creates the function with array_agg instead.
      '20270217000000',
      // CORE-010 follow-up: post_pay_run then wrote auth.uid()::text into
      // journal_entries.created_by, which is uuid on production — every
      // posting raised 42804. Re-defines it, and four other commands with the
      // same text-into-uuid write, uncast so the value adapts.
      '20270218000000',
      // Production carries two log_manual_audit_event overloads differing only
      // in p_resource_id's type. An untyped literal is resolved to the PREFERRED
      // text type before candidate selection, so no client call could reach the
      // uuid one and every manual audit write raised 42804. Collapses them into
      // one, drops the production-only overload, and adds the id validation.
      '20270219000000',
      // The employee audit body the repository installs already hashes to
      // production's; this pins that as an assertion instead of replacing a
      // body with an identical one.
      '20270220000000',
      // The Audit Log Action filter's event-type list. A function, not a
      // PostgREST row fetch: max_rows truncates a fetch to 1,000 rows, which on
      // production's busiest business offers 6 of 9 event types and leaves
      // 7,740 of 19,924 rows unfilterable.
      '20270221000000',
      // The till reserves its own invoice number, so a cashier's sale no longer
      // dies on can_write_business_data.
      '20270223000000',
      // can_write_business_data moves to production's 15 roles; the POS paths
      // that depended on it are re-gated on the till / the manager tier.
      '20270224000000',
      // audit_log: the write door closed in the repository (insert policy with
      // check (false), authenticated's write grants revoked), the redundant
      // audit_log_select dropped, and export_audit_log added so an export can
      // return every matching row with a true count and a checksum.
      '20270225000000',
      // Approval tokens: 30 minutes maximum, 15 by default, in both minting
      // functions, through one shared policy function. A request above the
      // ceiling is refused (22023), not silently clamped.
      '20270226000000',
      // POS sale audit: post_pos_sale writes its own hash-chained pos_sale
      // entry inside the sale's transaction, through a shared chain-and-insert
      // tail used by log_manual_audit_event too. Production holds 7 POS
      // invoices and 0 pos_sale entries.
      '20270227000000',
      // B-15: branch-bound payroll_manager isolation at the RLS boundary. The
      // payroll tier predicates gain a branch predicate derived through four
      // security-definer helpers; org-wide roles and branchless managers keep
      // organisation-wide scope; legacy payroll tables and paye_bands move to
      // authenticated-only policy roles.
      '20270228000000',
      // B-15: role gates for the six payroll and leave commands — calculate/
      // accrue add the unbranched payroll_manager; submit/approve add the
      // branch-scoped payroll_manager; post/reverse are narrowed to owner/
      // admin/accountant.
      '20270228000001',
      // B-12: enforce trimmed case-insensitive employee_number uniqueness
      // per business in PostgreSQL to match client CSV & form validation.
      '20270301000000',
      // CORE-005 / CORE-007: align log_table_change, business creation,
      // void_invoice, and verify_audit_chain onto canonical business-wide
      // Scheme 1 hashing with per-business serialization and cutover watermark.
      '20270302000000',
      // Fixed-assets PR A: seed the 7 standard asset categories via
      // seed_new_business(jsonb) wrapper and idempotently backfill active
      // non-deleted zero-category businesses.
      '20270303000000',
      // Fixed-assets PR B: normalized non-blank case-insensitive asset_number
      // uniqueness and strictly atomic import_fixed_assets_batch(uuid, jsonb)
      // RPC shared by /assets and /import.
      '20270304000000',
      // Phase C: restore default tax_configurations, FY 2026/27 paye_bands, and
      // Main Warehouse seeding + active zero-row backfill; revoke authenticated
      // EXECUTE on seed_new_business(jsonb) and legacy seed_new_business(uuid).
      '20270305000000',
      // Phase C: normalized product SKU & account code uniqueness plus strictly
      // atomic import_products_batch, import_contacts_batch, and
      // import_accounts_batch RPCs.
      '20270306000000',
      // B-15: expose the six command gate refusals as operator messages.
      '20270307000000',
      // Correct reserve_next_document_number's 20270223000000 STABLE declaration;
      // the forward ALTER restores VOLATILE so counter writes are not routed
      // through a read-only PostgREST transaction (SQLSTATE 25006).
      '20270308000000',
      // Healthcare financial journal parity restoration with line-level branch guards.
      '20270319000000',
      // Fix finalize-and-pay's active-invoice guard to use only valid invoice_status labels.
      '20270320000000',
      // TARGET 1C: narrow budget reads for payroll_manager without narrowing
      // the shared financial reader or changing write rules.
      '20270321000000',
      // Healthcare clinical lifecycle writes are serialized through authorized
      // commands; verified results are immutable and visit transitions reconcile.
      '20270322000000',
      // Healthcare claim settlement uses an atomic, retry-safe billing command.
      '20270323000000',
      // Pharmacy batch adjustments write stock and journal movement atomically.
      '20270324000000',
      // Healthcare diagnostics and radiology preserve visit/branch invariants.
      '20270325000000',
      // Healthcare keeps legacy branchless patient history intact and closes
      // direct procedure/order mutations behind lifecycle-aware commands.
      '20270326000000',
      // Manufacturing/expense writes gain tenant-bound product constraints;
      // historical mismatches remain NOT VALID for reviewed preflight.
      '20270327000000',
      // Legacy pharmacy locations require explicit reconciliation; dispense
      // COGS and retries are atomic and fail closed.
      '20270328000000',
      // Service classification corrections require an explicit mapping and
      // second-person approval; the applied catalogue backfill is untouched.
      '20270329000000',
      // Manufacturing commands reject products with a healthcare classification.
      '20270330000000',
    ]).toContain(latest);
    expect(versions.filter((v) => v === '20261103000000')).toHaveLength(1);
    expect(versions.filter((v) => v === '20261104000000')).toHaveLength(1);
  });

  it('adds MANUFACTURING to the operating-model vocabulary without dropping CONSTRUCTION', () => {
    expect(sql).toContain("'PROJECT_BASED', 'GRANT_FUNDED', 'CONSTRUCTION', 'MANUFACTURING'");
    // Both the table CHECK and the two validating RPCs must accept the new value.
    const occurrences = sql.split("'MANUFACTURING'").length - 1;
    expect(occurrences).toBeGreaterThan(3);
    // Construction keeps working: this migration never narrows its vocabulary.
    expect(CONSTRUCTION_SQL).toContain("'CONSTRUCTION'");
  });

  // ── §4a products.product_type ──────────────────────────────────────────────
  describe('products.product_type', () => {
    it('alters the existing column in place — never ADD COLUMN', () => {
      expect(sql).not.toMatch(/add\s+column\s+(if\s+not\s+exists\s+)?product_type/i);
      expect(sql).toContain('ALTER TABLE public.products');
      expect(sql).toContain('ALTER COLUMN product_type SET DEFAULT');
    });

    it('guards for idempotency before adding the constraint', () => {
      expect(sql).toContain('DROP CONSTRAINT IF EXISTS products_product_type_check');
      expect(sql).toContain('ADD CONSTRAINT products_product_type_check');
    });

    it('constrains the column to the four canonical manufacturing values', () => {
      for (const value of ['raw_material', 'wip', 'finished_good', 'trading_good']) {
        expect(sql).toContain(`'${value}'`);
      }
    });

    it('keeps the legacy product/service vocabulary the shipped UI still writes', () => {
      // Additive by decision: constraining the column to the four manufacturing
      // values alone would reclassify every existing product and make
      // ProductsPage fail with 23514 on every save.
      for (const value of ['product', 'service', 'goods', 'inventory']) {
        expect(sql).toContain(`'${value}'`);
      }
    });

    it('backfills only genuinely unrecognised rows', () => {
      // The UPDATE is scoped to values outside the accepted set, so no product
      // that already holds a known vocabulary value is rewritten.
      const update = sql.slice(sql.indexOf('UPDATE public.products'));
      expect(update).toContain("SET product_type = 'trading_good'");
      expect(update).toContain('NOT IN');
      expect(update).toContain('product_type IS NULL');
    });
  });

  // ── §4b inventory_locations.location_type ──────────────────────────────────
  describe('inventory_locations.location_type', () => {
    it('ADDs the column — it does not exist yet', () => {
      expect(sql).toContain('ALTER TABLE public.inventory_locations');
      expect(sql).toContain('ADD COLUMN IF NOT EXISTS location_type text NOT NULL DEFAULT');
    });

    it('constrains it to the four store types with warehouse as the default', () => {
      expect(sql).toContain("DEFAULT 'warehouse'");
      for (const value of ['warehouse', 'raw_materials_store', 'production_floor', 'finished_goods_store']) {
        expect(sql).toContain(`'${value}'`);
      }
      expect(sql).toContain('inventory_locations_location_type_check');
    });
  });

  // ── §4c WIP Inventory COA account ──────────────────────────────────────────
  describe('WIP Inventory account', () => {
    it('takes the first available code in 1200–1299, locked against concurrent writers', () => {
      expect(sql).toContain('generate_series(1200, 1299)');
      expect(sql).toContain('LOCK TABLE public.accounts IN SHARE ROW EXCLUSIVE MODE');
      expect(sql).toContain('FOR UPDATE');
      expect(sql).toContain('btrim(a.code) = codes.code::text');
    });

    it('is a system asset posted as a debit, parented to the Inventory group', () => {
      expect(sql).toContain("'WIP Inventory'");
      expect(sql).toContain("'asset', 'current_asset', 'debit', false, true, false");
      // 1140 Inventory group, with the 1100 Current Assets fallback.
      expect(sql).toContain("a.code = '1140'");
      expect(sql).toContain("a.code = '1100'");
    });

    it('is idempotent and backfills existing manufacturing businesses', () => {
      expect(sql).toContain('provision_manufacturing_coa_accounts');
      expect(sql).toContain("'MANUFACTURING' = ANY (COALESCE(b.operating_models, ARRAY[]::text[]))");
      expect(sql).toContain("lower(btrim(a.name)) = lower('WIP Inventory')");
    });
  });

  // ── §4d capability codes ───────────────────────────────────────────────────
  describe('manufacturing capability codes', () => {
    it('registers manufacturing.bom.manage in its own vocabulary', () => {
      expect(sql).toContain('create table if not exists public.manufacturing_capabilities');
      expect(sql).toContain("('manufacturing.bom.manage'");
      expect(sql).toContain('on conflict (code) do update');
    });

    it('grants through the established grants shape, not a new bespoke mechanism', () => {
      expect(sql).toContain('create table if not exists public.manufacturing_capability_grants');
      expect(sql).toContain('revoked_at');
      expect(sql).toContain('on public.manufacturing_capability_grants (business_id, user_id, capability)');
      expect(sql).toContain('where revoked_at is null');
    });

    it('does not create a second writer on a construction table', () => {
      expect(sql).not.toMatch(/alter\s+table\s+public\.construction_procurement_grants/i);
      expect(sql).not.toMatch(/create\s+table\s+(if\s+not\s+exists\s+)?public\.construction/i);
    });
  });

  // ── §5 provisioning ────────────────────────────────────────────────────────
  describe('provisioning', () => {
    it('creates the three typed stores', () => {
      expect(sql).toContain("('Raw Materials Store',   'raw_materials_store')");
      expect(sql).toContain("('Production Floor',      'production_floor')");
      expect(sql).toContain("('Finished Goods Store',  'finished_goods_store')");
    });

    it('grants manufacturing.bom.manage to the nominated owner', () => {
      expect(sql).toContain("'manufacturing.bom.manage'");
      expect(sql).toContain('provision_manufacturing_defaults');
    });

    it('fails closed: signed in, owner/admin, and MANUFACTURING selected', () => {
      expect(sql).toContain("IF NOT ('MANUFACTURING' = ANY (COALESCE(v_models, ARRAY[]::text[]))) THEN");
      expect(sql).toContain("v_role IS NULL OR v_role NOT IN ('owner', 'admin')");
      expect(sql).toContain("v_owner_role IS NULL OR v_owner_role NOT IN ('owner', 'admin')");
    });

    it('is idempotent and refuses execution by anon', () => {
      expect(sql).toContain('ON CONFLICT (business_id, user_id, capability) WHERE revoked_at IS NULL DO NOTHING');
      expect(sql).toContain('REVOKE ALL ON FUNCTION public.provision_manufacturing_defaults(uuid, uuid) FROM PUBLIC, anon');
      expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.provision_manufacturing_defaults(uuid, uuid) TO authenticated');
    });
  });

  it('verifies itself and leaves the construction vertical intact', () => {
    expect(sql).toContain('Manufacturing foundation not applied correctly');
    expect(sql).toContain("to_regprocedure('public.provision_construction_defaults(uuid,uuid)') IS NULL");
    expect(sql).toContain("to_regprocedure('public.grant_construction_procurement_capability(uuid,uuid,text,text)') IS NULL");
  });
});
