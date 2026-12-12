/**
 * R07 — Approvals, refunds, voids and correction safety: boundary evidence.
 *
 * Investigation result (traced end-to-end before writing this suite):
 *   UI: PosCart/PosSalesHistoryModal ask for "manager approval" via
 *   PosManagerApprovalModal, whose ONLY check is `pin.length >= 4` in the
 *   browser. handleManagerApproved closes the modal and invokes the pending
 *   action callback with a free-text name; the name is never even forwarded
 *   to processReturn/processVoid, which perform the financial mutation with
 *   raw client DML (invoice update / credit-note insert / movement insert).
 *   Server (post decision): canonical correction surface implemented in
 *   20260928000002 (commands + minimal state); the pre-implementation absence
 *   proofs below were superseded by presence records under the same identities.
 *
 * The anchored R07 records remain BLOCKED (POS.VOID, POS.REFUND,
 * FINANCE.REVERSAL — canonical command/approval/entitlement contract not yet
 * approved; no substitute command invented). This suite converts the
 * investigation into permanent machine-verified boundary facts: it attests
 * WHAT the migration chain enforces today and WHERE the false-approval attack
 * lands, so the decision-gated correction package has a deterministic
 * regression net the moment it is approved. No remediation is claimed here —
 * documentation-level verification records only (catalog/boundary truths),
 * mirroring the DEF-MIRROR/absence-proof precedent.
 *
 * All probes roll back; fixture immutability is proven afterwards.
 */
import { beforeAll, afterAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { seedFixture, identities } from './fixtures';
import { evidenceSuite, Blocked, safeError } from './evidence';

const test = evidenceSuite('r07-corrections');
const LAYER = 'real PostgreSQL17 full migration replay; synthetic identities; catalog and role-boundary probes inside rolled-back transactions; characterization records (boundary facts), no enforcement claimed';
const meta = (id: string, expected: string, source: string) => ({
  id, expected, remediation: 'R07', source, layer: LAYER,
});

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let orgs: Awaited<ReturnType<typeof seedFixture>>;
let replayError = '';
let auditBaseline = -1;
let seedError = '';
beforeAll(async () => {
  try { db = await createDatabaseFixture(); }
  catch (e) { replayError = String((e as Error).message).startsWith('Migration ') ? (e as Error).message : safeError(e); return; }
  try { orgs = await seedFixture(db.client);
    auditBaseline = (await db.client.query('select count(*)::int n from public.audit_log')).rows[0].n as number; }
  catch (e) { seedError = safeError(e); }
});
afterAll(async () => { if (db) await db.cleanup(); });
function ready() {
  if (!db) throw new Blocked(`Database bootstrap/replay unavailable: ${replayError}`);
  if (!orgs) throw new Blocked(`Synthetic fixture setup unavailable: ${seedError}`);
}
type C = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

// SUPERSEDED IN PLACE by OWNER DECISION 2026-09-26 (invoice edit policy,
// migration 20261014000000), per this suite's precedent. Original expectation
// (verbatim): "The correction surface is now server-bound: exactly the
// canonical R07 commands exist (request/authorize/consume/preflight/void/
// refund) and nothing else correction-shaped; raw approval "permissions"
// remain client-free". The owner-decided invoice approval adds an EXACTLY
// enumerated set; any other approval/correction-shaped function still fails.
test(meta('R07.APPROVAL.SERVER-COMMAND-SURFACE', 'The correction surface is server-bound: exactly the canonical R07 commands exist (request/authorize/consume/preflight/void/refund) plus the exactly-enumerated owner-decided invoice approval set (approve_invoice, set_invoice_approval_policy and their private guards; 20261014000000) and nothing else correction/approval-shaped; raw approval "permissions" remain client-free', 'supabase/migrations/20260928000002_r07_correction_commands.sql + supabase/migrations/20261014000000_period_lock_and_invoice_approval.sql'), async () => {
  ready();
  // Supersedes the pre-remediation absence record (R07.APPROVAL.NO-SERVER-COMMAND):
  // implementing the mandated contract makes the old "nothing exists" truth false.
  const names = (await db.client.query("select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")).rows.map((r: { proname: string }) => r.proname);
  const hits = names.filter((n: string) => /approv|refund|void|revers|correct|unpost/i.test(n));
  for (const expected of ['request_pos_approval','authorize_pos_approval','_ledgr_consume_pos_approval','_ledgr_correction_preflight','void_pos_sale_command','refund_pos_sale_command']) {
    expect(hits).toContain(expected);
  }
  // No foreign or duplicated correction-shaped entrypoints beyond the canonical six.
  const invoiceApproval = ['_ledgr_invoice_approval_guard','_ledgr_invoice_line_revokes_approval','_ledgr_invoice_needs_approval','_ledgr_revoke_invoice_approval','approve_invoice','set_invoice_approval_policy'];
  // P4C adds the independently-scoped Enterprise document workflow API and guards.
  const p4cWorkflows = [
    '_approval_business_entitled', '_approval_document_snapshot',
    '_approval_guard_journal_transition', '_approval_guard_pending_line_edit',
    '_approval_guard_purchase_order_transition', 'act_on_approval', 'can_approve_step',
    'get_approval_state', 'requires_approval', 'resubmit_approval',
    'save_approval_workflow', 'start_approval_workflow',
  ];
  // Construction procurement also has one separate receipt-policy command;
  // neither additive surface is part of the POS correction/token namespace.
  const constructionPolicy = ['approve_construction_receipt_posting_policy'];
  // Explicit Phase 6 RPCs and the role/branch-scoped journal reversal command;
  // any other approval/correction-shaped function still fails.
  const phase6Allowlist = ['approve_leave_request', 'reverse_pay_run', 'reverse_journal_entry', 'void_cash_deposit'];
  // Document correction (PR 2, 20270209000000) adds one non-POS void command and
  // its read-only eligibility gate, deliberately and enumerated here. It is a
  // separate namespace from the POS correction/token surface: it takes a
  // business invoice, posts reversing mirrors, and neither reads nor writes an
  // approval token. Listing it keeps this test's actual guarantee — that no
  // UNDOCUMENTED correction-shaped entrypoint appears — intact.
  // Supplier-bill correction (PR 4, 20270210000000) adds the same pair for
  // expenditure: one non-POS void command and its read-only gate. Same
  // namespace decision as above — it takes an expense, posts reversing mirrors,
  // and neither reads nor writes an approval token.
  // Payment reversal (20270212000000) adds one command and its read-only gate.
  // It is not a document correction: it does not void anything, it posts one
  // mirror of the settlement journal and keeps the payment row. Same namespace
  // decision as the two above, and the trusted bridge it calls lives in
  // ledgr_private, so it stays out of this public-schema enumeration.
  const paymentReversal = [
    'reverse_invoice_payment', 'invoice_payment_reversal_eligibility',
  ];
  // Void journal resolution (20270210000001) adds one private resolver, the
  // single place the gate and the command agree on which journals an invoice
  // owns. It is not a command: it posts nothing and writes nothing, and it is
  // revoked from PUBLIC/anon and granted to authenticated/service_role exactly
  // like the two functions that call it. It is enumerated because the
  // correction-shaped name ('..._void_journals') matches this test's pattern —
  // the guarantee is that no UNDOCUMENTED correction-shaped entrypoint exists,
  // not that private helpers are invisible.
  const voidJournalResolution = ['_ledgr_invoice_void_journals'];
  // Void after reversal (20270215000000) adds NO entrypoint at all: it re-issues
  // the two functions and the resolver above, which are already enumerated, and
  // touches nothing on the reversal side. There is therefore nothing to add
  // here, and that is the assertion — the owner decision is a change of
  // behaviour inside an existing command, not a wider correction surface.
  const documentCorrection = [
    'void_invoice', 'invoice_void_eligibility',
    'void_supplier_bill', 'supplier_bill_void_eligibility',
    ...paymentReversal, ...voidJournalResolution,
  ];
  expect(hits.sort()).toEqual([
    '_ledgr_consume_pos_approval','_ledgr_correction_preflight','authorize_pos_approval',
    'refund_pos_sale_command','request_pos_approval','void_pos_sale_command',
    ...invoiceApproval, ...constructionPolicy, ...p4cWorkflows, ...phase6Allowlist,
    ...documentCorrection,

  ].sort());
});

test(meta('R07.APPROVAL.SERVER-STATE', 'Minimal authoritative approval state exists server-side: pos_approvals (org/document/action/requester/approver/expiry/single-use) + pos_corrections ledger; financial documents remain untouched by approval columns; authorization never takes a PIN', 'supabase/migrations/20260928000002_r07_correction_commands.sql'), async () => {
  ready();
  // Supersedes the pre-remediation absence record (R07.APPROVAL.NO-SERVER-STATE).
  const tables = (await db.client.query("select table_name from information_schema.tables where table_schema='public' and table_name in ('pos_approvals','pos_corrections') order by 1")).rows.map((r: { table_name: string }) => r.table_name);
  expect(tables).toEqual(['pos_approvals', 'pos_corrections']);
  const apprCols = (await db.client.query("select column_name from information_schema.columns where table_schema='public' and table_name='pos_approvals'")).rows.map((r: { column_name: string }) => r.column_name);
  for (const col of ['business_id','document_id','action','requested_by','authorized_by','expires_at','consumed_at','consumed_by','token']) {
    expect(apprCols).toContain(col);
  }
  const cols = (await db.client.query("select table_name||'.'||column_name n from information_schema.columns where table_schema='public'")).rows.map((r: { n: string }) => r.n);
  const touchedDocs = cols.filter((entry: string) => entry.indexOf('.') > 0 && /approv|manager_pin/i.test(entry.split('.').pop() ?? '') && ['invoices','invoice_payments','invoice_lines','journal_entries'].indexOf(entry.split('.')[0]) >= 0);
  expect(touchedDocs).toEqual([]);
  const fns = (await db.client.query("select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")).rows.map((r: { proname: string }) => r.proname);
  expect(fns.filter((f: string) => /pin/i.test(f))).toEqual([]);
});

// SUPERSEDED IN PLACE by POST-CONTAINMENT HARDENING H-4 (2026-09-26), per
// this suite's precedent (absence proof → presence record, same identity).
// Original expectation (pre-H-4, verbatim): "The invoices table has no
// status-transition guard trigger (existing triggers only sync amount_due /
// updated_at): a void is executable by raw DML wherever permissions allow
// UPDATE". Migration 20261012000000 adds the direct-write guard; the
// behavioural proof is H04.INVOICE.POSTED-DIRECT-EDIT-DENIED (ic-containment).
test(meta('R07.VOID.NO-STATUS-GUARD', 'SUPERSEDED by H-4 (20261012000000): exactly one invoices trigger now references void — trg_invoices_zz_direct_write_guard, which refuses a direct (authenticated/anon) status→void/credit_note or edit of a posted invoice; void remains reachable only through the R07 SECURITY DEFINER commands. No other invoices trigger references void', 'supabase/migrations (chain-wide trigger scan) + supabase/migrations/20261012000000_post_containment_hardening.sql'), async () => {
  ready();
  const trg = (await db.client.query("select tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='invoices' and not t.tgisinternal order by 1")).rows.map((r: { tgname: string }) => r.tgname);
  expect(trg.length).toBeGreaterThan(0); // table is not trigger-free (inventory truth)
  const referencingVoid: string[] = [];
  for (const name of trg) {
    const def = (await db.client.query('select pg_get_functiondef(t.tgfoid) d from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relname=$1 and t.tgname=$2', ['invoices', name])).rows[0].d as string;
    if (/void/i.test(def)) referencingVoid.push(name);
  }
  expect(referencingVoid).toEqual(['trg_invoices_zz_direct_write_guard']);
});

// SHAPE-AWARE SINCE THE #438 SPLIT.
//
// This probe calls log_manual_audit_event with an all-literal payload, which is
// what the app does not do — and on production that is the difference between
// the two overloads. Where audit_log.resource_id is uuid and the function still
// declares p_resource_id text, the write raises 42804 and the ONLY honest
// expected outcome is that failure: the defect is real, it is recorded here, and
// the durable fix removes it (one overload, built from the effective body).
// Where the column is text — this repository's own shape — the boundary fact
// stands exactly as it always did.
//
// The shape is READ, not assumed from a flag: a build that quietly changed
// profiles must not silently flip which assertion runs.
test(meta('R07.AUDIT.SAME-TENANT-FABRICATED-ACCEPTED', 'Boundary fact: log_manual_audit_event accepts caller-fabricated event content (e.g., a forged approver string) for the caller own business; only the ACTOR is server-derived. Where audit_log.resource_id is uuid, the same call instead fails with 42804 — the recorded defect that the one-overload migration removes', 'supabase/migrations/20260815000000_phase8b_reconstruct_rpcs.sql'), async () => {
  ready();
  const resourceIdType = (await db.client.query(
    `select format_type(a.atttypid, a.atttypmod) as t from pg_attribute a
      where a.attrelid = 'public.audit_log'::regclass and a.attname = 'resource_id'
        and a.attnum > 0 and not a.attisdropped`)).rows[0].t as string;
  expect(['uuid', 'text']).toContain(resourceIdType);
  if (resourceIdType === 'uuid') {
    let caught: { code?: string } | undefined;
    try {
      await db.asRole('authenticated', identities.A_cashier.id, async (c: C) => {
        await c.query("select public.log_manual_audit_event($1,'pos_refund','invoices',$2,$3,null,$4::jsonb,$5)",
          [orgs.A.business, '9f9f9f9f-1313-4f4f-8f8f-131313131313', 'REC-000', JSON.stringify({ approverName: 'Ghost Manager', refundAmount: 1500 }), 'POS Refund of MK 1,500 for #REC-000 (Approved: Ghost Manager)']);
      });
    } catch (e) { caught = e as { code?: string }; }
    // Recorded, not suppressed: the probe passes only because the failure is the
    // documented one. Any other outcome is a silent change in behaviour.
    expect(caught?.code).toBe('42804');
    return;
  }
  await db.asRole('authenticated', identities.A_cashier.id, async (c: C) => {
    await c.query("select public.log_manual_audit_event($1,'pos_refund','invoices',$2,$3,null,$4::jsonb,$5)",
      [orgs.A.business, '9f9f9f9f-1313-4f4f-8f8f-131313131313', 'REC-000', JSON.stringify({ approverName: 'Ghost Manager', refundAmount: 1500 }), 'POS Refund of MK 1,500 for #REC-000 (Approved: Ghost Manager)']);
    // The audit READ tier does not include cashier (can_read_audit) — verify
    // what was written from the privileged observer position on the same
    // rolled-back connection (harness POS.SALE precedent).
    await c.query('reset role');
    const row = (await c.query("select notes, user_id from public.audit_log where business_id=$1 and resource_ref='REC-000'", [orgs.A.business])).rows[0];
    expect(row.notes as string).toContain('Ghost Manager');
    expect(String(row.user_id)).toBe(identities.A_cashier.id);
  });
});

test(meta('R07.AUDIT.CROSS-TENANT-DENIED', 'The audit write path still enforces tenant membership: the same fabrication attempt against a foreign business raises 42501', 'supabase/migrations/20260815000000_phase8b_reconstruct_rpcs.sql'), async () => {
  ready();
  let caught: { code?: string } | undefined;
  try {
    await db.asRole('authenticated', identities.A_cashier.id,
      "select public.log_manual_audit_event($1,'pos_refund','invoices',$2,$3,null,$4::jsonb,$5)",
      [orgs.B.business, 'r13-forged-x', 'REC-000', JSON.stringify({ approverName: 'Ghost Manager' }), 'Cross-tenant forged refund for org B REC-000']);
  } catch (e) { caught = e as { code?: string }; }
  expect(caught?.code).toBe('42501');
});

test(meta('R07.DATA-UNCHANGED', 'All R07 probes roll back: audit log, invoices and identity tables unchanged after the suite', 'tests/release/r07-corrections.test.ts'), async () => {
  ready();
  const q = (t: string) => db.client.query(`select count(*)::int n from public.${t}`).then((r: { rows: Array<{ n: number }> }) => r.rows[0].n);
  expect(await q('audit_log')).toBe(auditBaseline);
  expect(await q('invoices')).toBe(0);
  expect(await q('stock_movements')).toBe(0);
  expect(await q('contacts')).toBe(2);
  expect(await q('business_users')).toBe(14);
});
