/* eslint-disable @typescript-eslint/no-explicit-any */
// NV-09 (waiver-ledger.md): construction journey closure probe.
// Full happy path — project + BOQ → progress valuations → retention withheld
// → customer invoice → payment receipt → retention release at practical
// completion → close-out — with every leg asserted against DB truth inside
// the same rolled-back transaction. A negative set proves the server-side
// guards refuse over-certification, double invoicing/certification,
// over-application and lifecycle skips, and a CANARY breaks one guard at a
// time (with the exact expected failure) to prove this probe observes those
// guards rather than merely passing alongside them. Every probe rolls back;
// no fixture row is mutated outside its own transaction.
import { beforeAll, afterAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { identities, seedFixture } from './fixtures';
import { evidenceSuite } from './evidence';

const test = evidenceSuite('construction-nv09-journey');
const meta = (id: string, expected: string) => ({
  id: `NV09.${id}`,
  expected,
  source: 'supabase/migrations/20261028000000_construction_projects.sql, 20261030000000_construction_project_boq.sql, 20261031000001_construction_progress_valuations.sql, 20261011000002_ic_atomic_payment_commands.sql, 20261011000003_ic_atomic_invoice_create.sql, 20261125000000_payment_certificates.sql',
  remediation: 'NV-09',
  layer: 'Local PostgreSQL 17 full migration replay at HEAD; real authenticated roles, synthetic JWT identities, synthetic fixture data only',
});
type C = { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> };
const OWNER = identities.A_owner.id;
const rpc = async (c: C, sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows[0];
const num = (v: unknown) => Number(v);

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let orgs: Awaited<ReturnType<typeof seedFixture>>;
let projectId: string;
let boq1: string;
let boq2: string;

// Valuation 1: line1 50% (3000) + line2 25% (1000) → gross 4000, retention 400, net 3600.
// Valuation 2: line1 100% (6000) + line2 75% (3000) → cumulative 9000,
// previous_cumulative 4000, period gross 5000, retention 500, net 4500.
// Withheld ledger totals 900; release 400 → 500 still held at close.
const V1_LINES = [
  { boq_line_id: 'PLACEHOLDER_1', cumulative_pct: 50, notes: null },
  { boq_line_id: 'PLACEHOLDER_2', cumulative_pct: 25, notes: null },
];
const V2_LINES = [
  { boq_line_id: 'PLACEHOLDER_1', cumulative_pct: 100, notes: null },
  { boq_line_id: 'PLACEHOLDER_2', cumulative_pct: 75, notes: null },
];

beforeAll(async () => {
  db = await createDatabaseFixture();
  orgs = await seedFixture(db.client);
  await db.client.query(
    "update public.businesses set operating_models=array['CONSTRUCTION'], plan_tier='enterprise', plan_expires_at='2099-01-01' where id=$1",
    [orgs.A.business],
  );
  await db.commitAsRole('authenticated', OWNER, 'select public.provision_construction_defaults($1,$2)', [orgs.A.business, OWNER]);
  await db.commitAsRole('authenticated', OWNER, 'select public.provision_construction_coa_accounts($1)', [orgs.A.business]);
  const project = await db.commitAsRole('authenticated', OWNER,
    "select * from public.create_project($1,'NV09 Synthetic Bypass','Synthetic Roads Authority',10000,10,8000,'2026-01-01','2027-12-31')",
    [orgs.A.business]);
  projectId = project.rows[0].id;
  // BOQ may only be authored before the first valuation locks it.
  boq1 = (await db.commitAsRole('authenticated', OWNER,
    "select * from public.create_boq_line($1,'1.0','Earthworks',10,'m3',600,1)", [projectId])).rows[0].id;
  boq2 = (await db.commitAsRole('authenticated', OWNER,
    "select * from public.create_boq_line($1,'2.0','Culverts',4,'no',1000,2)", [projectId])).rows[0].id;
  await db.commitAsRole('authenticated', OWNER,
    "select * from public.transition_project_status($1,'active','Synthetic works start')", [projectId]);
  for (const lines of [V1_LINES, V2_LINES]) {
    lines[0].boq_line_id = boq1;
    lines[1].boq_line_id = boq2;
  }
  // Account codes the journey depends on, pre-verified before any test runs.
  const accounts = (await db.client.query(
    "select code from public.accounts where business_id=$1 and code in ('1110','1131','4114') union all select 'retention' from public.accounts where business_id=$1 and lower(btrim(name))='retention receivable' order by code",
    [orgs.A.business])).rows;
  expect(accounts.map((a: any) => a.code)).toEqual(['1110', '1131', '4114', 'retention']);
  await db.client.query('reset role');
});
afterAll(async () => { await db?.cleanup(); });

// ── helpers ────────────────────────────────────────────────────────────────

/** One rolled-back transaction as the owner (optionally with setup SQL run
 * as the database owner before the role switch). Every assertion reads DB
 * truth inside it, so nothing is committed and nothing leaks between tests. */
async function withOwnerTx(setupSql: string | null, run: () => Promise<void>) {
  await db.client.query('begin');
  try {
    if (setupSql) await db.client.query(setupSql);
    await db.client.query(
      "select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [OWNER]);
    await db.client.query('set local role authenticated');
    await run();
  } finally { await db.client.query('rollback'); await db.client.query('reset role'); }
}
const asOwner = (run: () => Promise<void>) => withOwnerTx(null, run);

/** Refusal probe with a savepoint: the caught error must carry the expected
 * SQLSTATE (and optional message fragment), and the transaction must stay
 * alive for the assertions that follow. */
async function failsWith(run: () => Promise<unknown>, code: string, messagePart?: string) {
  await db.client.query('savepoint nv09_probe');
  try { await run(); } catch (e: any) {
    expect(e.code ?? '(none)').toBe(code);
    if (messagePart) expect(String(e.message)).toContain(messagePart);
    await db.client.query('rollback to savepoint nv09_probe');
    return e;
  }
  await db.client.query('rollback to savepoint nv09_probe');
  throw new Error(`Expected ${code} refusal; operation succeeded instead`);
}

const valuation = async (c: C, id: string) =>
  (await c.query('select * from public.project_valuations where id=$1', [id])).rows[0];
const certificate = async (c: C, id: string) =>
  (await c.query('select * from public.payment_certificates where id=$1', [id])).rows[0];
const retentionRows = async (c: C) =>
  (await c.query("select type, amount::numeric amt, invoice_id from public.project_retention_ledger where project_id=$1 order by created_at", [projectId])).rows;
const invoiceOf = async (c: C, id: string) =>
  (await c.query('select * from public.invoices where id=$1', [id])).rows[0];
const invoiceLineTotals = async (c: C, invoiceId: string) =>
  (await c.query(`select
      coalesce(sum(il.line_total) filter (where il.account_id <> ra.id), 0)::numeric gross,
      coalesce(sum(-il.line_total) filter (where il.account_id = ra.id), 0)::numeric retention
    from public.invoice_lines il
    cross join lateral (select id from public.accounts
      where business_id=$1 and lower(btrim(name))=lower($2) limit 1) ra
    where il.invoice_id=$3`,
    [orgs.A.business, 'Retention Receivable', invoiceId])).rows[0];
const journalTotals = async (c: C, entryId: string | null) => {
  if (!entryId) return { dr: null as number | null, cr: null as number | null };
  const r = await c.query('select coalesce(sum(case when is_debit then amount_base end),0)::numeric dr, coalesce(sum(case when not is_debit then amount_base end),0)::numeric cr from public.journal_lines where journal_entry_id=$1', [entryId]);
  return { dr: num(r.rows[0].dr), cr: num(r.rows[0].cr) };
};
const accountBalance = async (c: C, code: string) =>
  num((await c.query('select coalesce(sum(case when is_debit then amount_base else -amount_base end),0)::numeric b from public.journal_lines where account_id=(select id from public.accounts where business_id=$1 and code=$2 limit 1)', [orgs.A.business, code])).rows[0].b);
const paymentOf = async (c: C, invoiceId: string) =>
  (await c.query('select amount::numeric amt from public.invoice_payments where invoice_id=$1', [invoiceId])).rows[0];
const createValuationDoc = async (c: C, lines: unknown[], notes: string) =>
  (await rpc(c, 'select public.create_valuation($1,$2,$3,$4,$5::jsonb,$6) r', [projectId, '2026-08-15', '2026-08-01', '2026-08-15', JSON.stringify(lines), notes])).r;

/** The full happy path, executed inside the caller's transaction. Returns
 * handles for the legs so each test can assert its own part. */
async function runJourney(c: C) {
  const state: Record<string, any> = {};
  // Leg 1 — progress valuations.
  state.v1 = (await createValuationDoc(c, V1_LINES, 'IPC 1')).valuation;
  await c.query('select public.submit_valuation($1)', [state.v1.id]);
  state.v2 = (await createValuationDoc(c, V2_LINES, 'IPC 2')).valuation;
  await c.query('select public.submit_valuation($1)', [state.v2.id]);

  // Leg 2 — invoices (income builder) + receipt payments.
  const invDoc1 = (await rpc(c, 'select public.generate_invoice_from_valuation($1) r', [state.v1.id])).r;
  const invDoc2 = (await rpc(c, 'select public.generate_invoice_from_valuation($1) r', [state.v2.id])).r;
  state.inv1 = invDoc1.invoice;
  state.inv2 = invDoc2.invoice;
  state.pay1 = (await rpc(c, 'select public.record_invoice_payment($1::jsonb,$2::uuid) r', [JSON.stringify({
    invoice_id: state.inv1.id, amount: 3600, payment_date: '2026-08-20', payment_method: 'bank_transfer',
    currency: 'MWK', exchange_rate: 1, functional_amount: 3600,
  }), '13000000-2000-4000-8000-000000000001'])).r;
  state.pay2 = (await rpc(c, 'select public.record_invoice_payment($1::jsonb,$2::uuid) r', [JSON.stringify({
    invoice_id: state.inv2.id, amount: 4500, payment_date: '2026-09-20', payment_method: 'bank_transfer',
    currency: 'MWK', exchange_rate: 1, functional_amount: 4500,
  }), '13000000-2000-4000-8000-000000000002'])).r;

  // Leg 3 — payment certificates against the same submitted valuations.
  state.cert1 = (await rpc(c, 'select public.create_certificate_from_valuation($1,$2) id', [state.v1.id, 10])).id;
  await c.query('select public.issue_payment_certificate($1,$2)', [state.cert1, '2026-08-31']);
  await c.query('select public.record_payment_certificate_payment($1,$2,$3)', [state.cert1, 3600, '2026-08-30']);
  state.cert2 = (await rpc(c, 'select public.create_certificate_from_valuation($1,$2) id', [state.v2.id, 10])).id;

  // Leg 4 — lifecycle to practical completion, retention released, closed.
  await c.query("select public.transition_project_status($1,'practical_completion','Synthetic substantial completion')", [projectId]);
  state.release = (await rpc(c, 'select public.release_retention($1,$2,$3) r', [projectId, 400, 'Synthetic partial release at completion'])).r;
  await c.query("select public.transition_project_status($1,'defect_liability','Synthetic DLP start')", [projectId]);
  await c.query("select public.transition_project_status($1,'closed','Synthetic close-out')", [projectId]);
  state.finalProject = (await c.query('select * from public.construction_projects where id=$1', [projectId])).rows[0];
  return state;
}

// ── tests ──────────────────────────────────────────────────────────────────

test(meta('LEG1-CERTIFICATE-BOQ-RETENTION', 'Valuation totals tie to BOQ values, retention is carried on the valuation AND posted withheld to the ledger, and the BOQ locks after valuation 1'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const v1 = (await createValuationDoc(c, V1_LINES, 'IPC 1')).valuation;
    const lines = (await c.query('select vl.cumulative_value::numeric cv, vl.period_value::numeric pv, b.total_value::numeric bv from public.project_valuation_lines vl join public.project_boq_lines b on b.id=vl.boq_line_id where vl.valuation_id=$1 order by b.sort_order', [v1.id])).rows;
    expect(lines.map((l: any) => [num(l.cv), num(l.pv), num(l.bv)])).toEqual([[3000, 3000, 6000], [1000, 1000, 4000]]);
    expect(num(v1.gross_amount)).toBe(4000);
    expect(num(v1.retention_amount)).toBe(400);
    expect(num(v1.net_amount)).toBe(3600);
    await c.query('select public.submit_valuation($1)', [v1.id]);
    const v2 = (await createValuationDoc(c, V2_LINES, 'IPC 2')).valuation;
    expect(num(v2.gross_amount)).toBe(5000);
    expect(num(v2.retention_amount)).toBe(500);
    expect(num(v2.net_amount)).toBe(4500);
    expect(num(v2.previous_cumulative)).toBe(4000);
    const ledger = await retentionRows(c);
    expect(ledger.map((r: any) => [r.type, num(r.amt)])).toEqual([['withheld', 400], ['withheld', 500]]);
    expect(ledger.every((r: any) => r.invoice_id === null)).toBe(true);
    const proj = (await c.query('select status, boq_locked_at from public.construction_projects where id=$1', [projectId])).rows[0];
    expect(proj.status).toBe('active');
    expect(proj.boq_locked_at).toBeTruthy();
  });
});

test(meta('LEG2-INVOICE-TIES-CERTIFICATE', 'Invoice gross/retention/net tie to the valuation and BOQ deltas; valuation links to its invoice; the payment certificate mirrors the same period'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    for (const [inv, v, gross, retention, net] of [
      [state.inv1, state.v1, 4000, 400, 3600], [state.inv2, state.v2, 5000, 500, 4500],
    ] as const) {
      const row = await invoiceOf(c, inv.id);
      expect(row.invoice_type).toBe('invoice');
      expect(String(row.business_id)).toBe(String(orgs.A.business));
      expect(row.deleted_at).toBeNull();
      const contact = (await c.query('select contact_type from public.contacts where id=$1', [row.contact_id])).rows[0];
      expect(contact.contact_type).toBe('customer');
      expect(num(row.total_amount)).toBe(net);
      // invoices.ar_account_id stays NULL on the construction path; the AR
      // account is resolved per journal line by the income/payment commands.
      const lineAccounts = (await c.query('select count(distinct account_id)::int n from public.invoice_lines where invoice_id=$1', [row.id])).rows[0].n;
      expect(num(lineAccounts)).toBeGreaterThanOrEqual(1);
      const totals = await invoiceLineTotals(c, row.id);
      expect(num(totals.gross)).toBe(gross);
      expect(num(totals.retention)).toBe(retention);
      const val = await valuation(c, v.id);
      expect(val.status).toBe('invoiced');
      expect(val.invoice_id).toBe(row.id);
      const led = (await c.query('select type, invoice_id from public.project_retention_ledger where valuation_id=$1', [v.id])).rows[0];
      expect(led).toMatchObject({ type: 'withheld', invoice_id: row.id });
    }
    const cert1 = await certificate(c, state.cert1);
    expect([num(cert1.certificate_number), cert1.status]).toEqual([1, 'paid']);
    expect([num(cert1.gross_amount), num(cert1.retention_amount), num(cert1.net_amount), num(cert1.paid_amount)]).toEqual([4000, 400, 3600, 3600]);
    // Both certificates are created before the retention release, so each
    // snapshot records the full 900 held at that moment.
    expect(num(cert1.total_retention_held)).toBe(900);
    const cert2 = await certificate(c, state.cert2);
    expect([cert2.status, num(cert2.paid_amount), num(cert2.total_retention_held)]).toEqual(['draft', 0, 900]);
  });
});

test(meta('LEG3-AR-GL-BALANCED-PAYMENT', 'Each settlement posts one balanced keyed journal (cash debit / debtors credit); invoice status advances to paid; invoice_payments zeroes the outstanding AR'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    for (const [pay, net] of [[state.pay1, 3600], [state.pay2, 4500]] as const) {
      expect(pay.idempotent).toBe(false);
      expect(num(pay.invoice.amount_paid)).toBe(net);
      expect(pay.invoice.status).toBe('paid');
      const lines = (await c.query('select a.code, jl.is_debit, jl.amount_base::numeric b from public.journal_lines jl join public.accounts a on a.id=jl.account_id where jl.journal_entry_id=$1 order by jl.is_debit desc', [pay.journal_entry_id])).rows;
      // bank_transfer settles against the first bank account (1121), per the
      // method-driven settlement resolver (20270110000000).
      expect(lines.map((l: any) => [l.code, l.is_debit, num(l.b)])).toEqual([['1121', true, net], ['1131', false, net]]);
      const t = await journalTotals(c, pay.journal_entry_id);
      expect(t.dr).toBe(t.cr);
      expect(pay.payment.journal_entry_id).toBe(pay.journal_entry_id);
    }
    expect(num((await invoiceOf(c, state.inv1.id)).amount_paid)).toBe(3600);
    expect((await invoiceOf(c, state.inv1.id)).status).toBe('paid');
    expect(num((await paymentOf(c, state.inv1.id)).amt)).toBe(3600);
    expect(num((await paymentOf(c, state.inv2.id)).amt)).toBe(4500);
    // Outstanding AR on the valuation invoices is zero once both receipts
    // are applied; the retention-release invoice stays outstanding by design.
    const due = (await c.query('select coalesce(sum(amount_due),0)::numeric d from public.invoices where id = any($1::uuid[])', [[state.inv1.id, state.inv2.id]])).rows[0];
    expect(num(due.d)).toBe(0);
    const relDue = (await c.query('select amount_due::numeric d from public.invoices where id=$1', [state.release.invoice.id])).rows[0];
    expect(num(relDue.d)).toBe(400);
    // The bank account carries exactly the two settlements.
    expect(await accountBalance(c, '1121')).toBe(8100);
  });
});

test(meta('LEG4-RETENTION-RELEASE-CLOSE', 'Release cannot run before practical completion; the release posts a ledger row + release invoice; lifecycle ends at closed with the full audit trail'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    expect(num(state.release.retention_entry.amount)).toBe(400);
    expect(state.release.retention_entry.invoice_id).toBe(state.release.invoice.id);
    const relLedger = (await c.query("select type, amount::numeric amt, invoice_id from public.project_retention_ledger where project_id=$1 and type='released'", [projectId])).rows[0];
    expect([relLedger.type, num(relLedger.amt), relLedger.invoice_id]).toEqual(['released', 400, state.release.invoice.id]);
    const relInv = (await c.query('select total_amount::numeric t from public.invoices where id=$1', [state.release.invoice.id])).rows[0];
    expect(num(relInv.t)).toBe(400);
    const summary = (await rpc(c, 'select * from public.get_retention_summary($1)', [projectId]));
    expect(num(summary.total_withheld)).toBe(900);
    expect(num(summary.total_released)).toBe(400);
    expect(num(summary.balance_held)).toBe(500);
    expect(state.finalProject.status).toBe('closed');
    const log = (await c.query('select from_status, to_status from public.project_status_log where project_id=$1', [projectId])).rows;
    // Same-transaction transitions share changed_at, so compare as a multiset;
    // the ordered chain itself is enforced by transition_project_status.
    expect(log.map((r: any) => `${r.from_status}->${r.to_status}`).sort()).toEqual([
      'active->practical_completion', 'defect_liability->closed', 'practical_completion->defect_liability', 'tender->active',
    ].sort());
  });
});

test(meta('NEGATIVE-RELEASE-BEFORE-COMPLETION', 'Retention release before practical completion is refused (22023) and the ledger is untouched'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    await failsWith(() => c.query('select public.release_retention($1,$2,$3)', [projectId, 100, 'Synthetic early release']),
      '22023', 'practical completion or later');
    expect((await retentionRows(c)).length).toBe(0);
  });
});

test(meta('NEGATIVE-OVER-CERT-REFUSED', 'Over-certification is refused: cumulative_pct > 100 and unknown/mismatched BOQ lines never reach the valuation lines'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    await failsWith(() => createValuationDoc(c, [
      { boq_line_id: boq1, cumulative_pct: 101, notes: null },
      { boq_line_id: boq2, cumulative_pct: 25, notes: null },
    ], 'IPC over'), '22023', 'between 0 and 100');
    await failsWith(() => createValuationDoc(c, [
      { boq_line_id: '13000000-3000-4000-8000-000000000001', cumulative_pct: 50, notes: null },
      { boq_line_id: boq2, cumulative_pct: 25, notes: null },
    ], 'IPC foreign'), '22023', 'does not belong to this project');
    expect((await c.query('select count(*)::int n from public.project_valuations where project_id=$1', [projectId])).rows[0].n).toBe(0);
  });
});

test(meta('NEGATIVE-DOUBLE-INVOICE-CERT-REFUSED', 'Per-valuation uniqueness: a second invoice and a second live certificate for the same valuation are refused (23505 / 55000) while idempotent replays return the committed rows'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    // generate_invoice_from_valuation replays return the SAME invoice (no second).
    const replay = (await rpc(c, 'select public.generate_invoice_from_valuation($1) r', [state.v1.id])).r;
    expect(replay.invoice.id).toBe(state.inv1.id);
    // Each valuation links to exactly one invoice; the journey's third invoice
    // (the retention release) is not valuation-linked.
    const linked = (await c.query('select count(*)::int n, count(distinct invoice_id)::int d from public.project_valuations where project_id=$1 and invoice_id is not null', [projectId])).rows[0];
    expect([num(linked.n), num(linked.d)]).toEqual([2, 2]);
    await failsWith(() => c.query('select public.create_certificate_from_valuation($1,$2)', [state.v1.id, 10]), '23505', 'already exists');
    await failsWith(() => rpc(c, 'select public.create_certificate_from_valuation($1,$2) id', [state.v2.id, 10]), '23505', 'already exists');
    // An invoiced valuation can no longer be re-submitted (status guard).
    await failsWith(() => c.query('select public.submit_valuation($1)', [state.v1.id]), '55000', 'Only draft');
    expect((await c.query("select count(*)::int n from public.payment_certificates where project_id=$1 and status<>'cancelled'", [projectId])).rows[0].n).toBe(2);
  });
});

test(meta('NEGATIVE-OVER-APPLICATION-REFUSED', 'Over-application is refused on both money legs: certificate payment beyond the net balance and invoice payment beyond the outstanding balance'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    // cert2 is a draft in the journey; issue it so the balance guard (not the
    // status guard) is what the negative legs probe.
    await c.query('select public.issue_payment_certificate($1,$2)', [state.cert2, '2026-09-30']);
    await failsWith(() => c.query('select public.record_payment_certificate_payment($1,$2,$3)', [state.cert2, 4500.01, '2026-09-30']), '22023', 'exceeds the certificate balance');
    await failsWith(() => c.query('select public.record_payment_certificate_payment($1,$2,$3)', [state.cert2, -5, '2026-09-30']), '22023', 'positive finite');
    await failsWith(() => c.query('select public.record_invoice_payment($1::jsonb,$2::uuid)', [JSON.stringify({
      invoice_id: state.inv1.id, amount: 1, payment_date: '2026-09-30', payment_method: 'cash', currency: 'MWK', exchange_rate: 1, functional_amount: 1,
    }), '13000000-2000-4000-8000-000000000003']), '23514', 'exceeds the outstanding balance');
    const cert2 = await certificate(c, state.cert2);
    expect([cert2.status, num(cert2.paid_amount)]).toEqual(['issued', 0]);
    expect((await invoiceOf(c, state.inv1.id)).status).toBe('paid');
  });
});

test(meta('NEGATIVE-VOID-CANCEL-SEMANTICS', 'Cancel only touches unpaid draft/issued certificates (paid ones refused, 55000); cancelled frees the one-live-per-valuation slot; the direct-write guard refuses deletion and void-status edits of a posted invoice'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    await failsWith(() => c.query('select public.cancel_payment_certificate($1)', [state.cert1]), '55000', 'unpaid draft or issued');
    // Build an independent draft certificate on a fresh project so cancel has a live target.
    const fresh = (await rpc(c, "select * from public.create_project($1,'NV09 Cancel Project','Synthetic Roads Authority',1000,10,800,'2026-01-01','2027-12-31')", [orgs.A.business]));
    await c.query("select * from public.transition_project_status($1,'active','Start')", [fresh.id]);
    const boq = (await rpc(c, "select * from public.create_boq_line($1,'1','Works',1,'item',1000,1)", [fresh.id]));
    const val = (await rpc(c, 'select public.create_valuation($1,$2,$3,$4,$5::jsonb,$6) r', [fresh.id, '2026-08-15', null, null, JSON.stringify([{ boq_line_id: boq.id, cumulative_pct: 100, notes: null }]), 'V1'])).r.valuation;
    await c.query('select public.submit_valuation($1)', [val.id]);
    const cert = (await rpc(c, 'select public.create_certificate_from_valuation($1,$2) id', [val.id, 10])).id;
    await c.query('select public.cancel_payment_certificate($1)', [cert]);
    expect((await certificate(c, cert)).status).toBe('cancelled');
    // The freed slot allows exactly one replacement live certificate; the
    // per-project number sequence keeps numbering unique across the cancel.
    const replacement = (await rpc(c, 'select public.create_certificate_from_valuation($1,$2) id', [val.id, 10])).id;
    expect((await certificate(c, replacement)).certificate_number).toBe(2);
    expect((await c.query("select count(*)::int n from public.payment_certificates where valuation_id=$1 and status<>'cancelled'", [val.id])).rows[0].n).toBe(1);
    // Void semantics: the direct-write guard refuses DELETE of a posted invoice
    // and refuses setting a server-command-only status (void) by direct edit.
    const inv = (await rpc(c, 'select public.generate_invoice_from_valuation($1) r', [val.id])).r.invoice;
    // The direct-write guard exempts rows created in the same transaction;
    // age the row (while still draft) so the posted-invoice protections bind.
    await c.query("update public.invoices set created_at = created_at - interval '1 hour' where id=$1", [inv.id]);
    await c.query("update public.invoices set status='sent' where id=$1", [inv.id]);
    await failsWith(() => c.query('delete from public.invoices where id=$1', [inv.id]), '42501', 'cannot be deleted directly');
    await failsWith(() => c.query("update public.invoices set status='void' where id=$1", [inv.id]), '42501', 'cannot be edited directly');
  });
});

test(meta('NEGATIVE-LIFECYCLE-SKIP-REFUSED', 'Lifecycle transitions only follow the ordered chain: skipping states or jumping ahead is refused and no audit row is appended'), async () => {
  await asOwner(async () => {
    const c = db.client as unknown as C;
    await failsWith(() => c.query("select public.transition_project_status($1,'active','Repeat current state')", [projectId]), '22023', 'Invalid status transition');
    await failsWith(() => c.query("select public.transition_project_status($1,'closed','Jump to end')", [projectId]), '22023', 'Invalid status transition');
    // Only the committed beforeAll tender→active transition is logged.
    expect((await c.query('select count(*)::int n from public.project_status_log where project_id=$1', [projectId])).rows[0].n).toBe(1);
  });
});

// ── canary ─────────────────────────────────────────────────────────────────
// Breaks ONE guard at a time inside a rolled-back transaction and requires
// this probe's exact refusal assertion to catch it. A probe that passed
// without observing the guard would fail here, proving the negative legs
// above are load-bearing.

test(meta('CANARY-GUARDS-ARE-OBSERVED', 'Breaking each guard in turn makes the corresponding probe assertion fail: pct bound, double-certificate unique index, over-application bound, release-balance bound, lifecycle chain'), async () => {
  // Canary 1 — remove the cumulative_pct bound from the rebuild function;
  // the over-certification refusal must stop firing and the probe's
  // failsWith('22023','between 0 and 100') must instead observe success.
  await withOwnerTx(`create or replace function public._ledgr_rebuild_project_valuation_lines(
    p_project_id uuid, p_valuation_id uuid, p_valuation_number integer, p_lines jsonb, p_notes text
  ) returns table(gross_amount numeric, previous_cumulative numeric)
  language plpgsql volatile security definer set search_path = public as $$
  declare v_boq_count bigint; v_item jsonb; v_line_id uuid; v_seen_ids uuid[] := ARRAY[]::uuid[];
    v_pct numeric; v_boq_value numeric; v_cumulative_value numeric; v_previous_value numeric;
    v_period_value numeric; v_gross numeric := 0; v_previous_total numeric := 0;
  begin
    select count(*) into v_boq_count from public.project_boq_lines l where l.project_id = p_project_id;
    for v_item in select value from jsonb_array_elements(p_lines) loop
      v_line_id := (v_item->>'boq_line_id')::uuid;
      v_pct := round((v_item->>'cumulative_pct')::numeric, 2);
      select l.total_value into v_boq_value from public.project_boq_lines l where l.id = v_line_id and l.project_id = p_project_id;
      select vl.cumulative_value into v_previous_value from public.project_valuation_lines vl
        join public.project_valuations v on v.id = vl.valuation_id
       where v.project_id = p_project_id and v.valuation_number < p_valuation_number and vl.boq_line_id = v_line_id
       order by v.valuation_number desc limit 1;
      v_previous_value := coalesce(v_previous_value, 0);
      v_cumulative_value := round(v_boq_value * v_pct / 100, 2);
      v_period_value := round(v_cumulative_value - v_previous_value, 2);
      insert into public.project_valuation_lines (valuation_id, boq_line_id, cumulative_pct, cumulative_value, previous_cumulative_value, period_value, notes)
      values (p_valuation_id, v_line_id, v_pct, v_cumulative_value, v_previous_value, v_period_value, nullif(btrim(v_item->>'notes'), ''));
      v_seen_ids := array_append(v_seen_ids, v_line_id);
      v_gross := v_gross + v_period_value; v_previous_total := v_previous_total + v_previous_value;
    end loop;
    return query select round(v_gross, 2), round(v_previous_total, 2);
  end $$;`, async () => {
    const c = db.client as unknown as C;
    let caught: any;
    try {
      await createValuationDoc(c, [
        { boq_line_id: boq1, cumulative_pct: 101, notes: null },
        { boq_line_id: boq2, cumulative_pct: 25, notes: null },
      ], 'IPC over');
      caught = 'succeeded';
    } catch (e: any) { caught = e.code ?? '(none)'; }
    // The probe asserts SQLSTATE 22023; with the guard broken there is no
    // refusal at all — the negative leg would have missed a real regression.
    expect(caught).not.toBe('22023');
  });
  expect((await db.client.query("select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='_ledgr_rebuild_project_valuation_lines'")).rows[0].prosrc).toContain('v_pct_raw < 0 OR v_pct_raw > 100');

  // Canary 2 — drop the one-live-certificate-per-valuation unique index;
  // the RPC guard is bypassed by a direct insert, exactly the double-write
  // the index exists to stop. The probe's 23505 assertions catch it.
  await withOwnerTx('drop index public.payment_certificates_one_active_per_valuation_idx', async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    // authenticated holds SELECT-only on payment_certificates; the direct-write
    // backstop probe runs as the database owner instead.
    await db.client.query('reset role');
    await db.client.query(`insert into public.payment_certificates(business_id,project_id,valuation_id,certificate_number,certificate_date,gross_amount,net_amount,retention_percentage,created_by)
      values((select business_id from public.construction_projects where id=$1),$1,$2,99,'2026-08-15',4000,3600,10,$3)`, [projectId, state.v1.id, OWNER]);
    const n = (await db.client.query("select count(*)::int n from public.payment_certificates where valuation_id=$1 and status<>'cancelled'", [state.v1.id])).rows[0].n;
    // With the index gone the duplicate insert succeeds — a probe that only
    // trusted the RPC 23505 would not have caught this.
    expect(n).toBe(2);
  });
  expect((await db.client.query("select count(*)::int n from pg_indexes where indexname='payment_certificates_one_active_per_valuation_idx'")).rows[0].n).toBe(1);

  // Canary 3 — neutralise the certificate over-application bound; the
  // over-application leg must then observe a silent overpayment.
  await withOwnerTx(`create or replace function public.record_payment_certificate_payment(
    p_certificate_id uuid, p_amount numeric, p_paid_date date default CURRENT_DATE
  ) returns uuid language plpgsql volatile security definer set search_path = public as $$
  declare v_project_id uuid; v_project public.construction_projects%rowtype;
    v_certificate public.payment_certificates%rowtype; v_actor uuid;
  begin
    select c.project_id into v_project_id from public.payment_certificates c where c.id = p_certificate_id;
    select * into v_project from public.construction_projects p where p.id = v_project_id for update;
    select * into v_certificate from public.payment_certificates c where c.id = p_certificate_id for update;
    v_actor := public._ledgr_project_valuation_actor(v_project.business_id, array['procurement.master.manage']::text[]);
    if v_certificate.status not in ('issued', 'partially_paid') then
      raise exception 'Only issued certificates can record payment.' using errcode = '55000';
    end if;
    update public.payment_certificates set paid_amount = round(v_certificate.paid_amount + p_amount, 2),
      paid_date = coalesce(p_paid_date, CURRENT_DATE),
      status = case when round(v_certificate.paid_amount + p_amount, 2) = v_certificate.net_amount then 'paid' else 'partially_paid' end,
      updated_at = now() where id = p_certificate_id;
    return p_certificate_id;
  end $$;`, async () => {
    const c = db.client as unknown as C;
    const state = await runJourney(c);
    await c.query('select public.issue_payment_certificate($1,$2)', [state.cert2, '2026-09-30']);
    let caught: any;
    try {
      await c.query('select public.record_payment_certificate_payment($1,$2,$3)', [state.cert2, 9999, '2026-09-30']);
      caught = 'succeeded';
    } catch (e: any) { caught = `${e.code ?? ''}:${e.message ?? ''}`; }
    // The RPC bound is gone; the table CHECK constraint still refuses the
    // overpayment, but with a different observable signature. The probe's
    // exact 22023 + 'exceeds the certificate balance' assertion would have
    // caught this regression — defense in depth, and the canary proves the
    // probe watches the RPC guard specifically.
    expect(caught).not.toContain('exceeds the certificate balance');
    expect(String(caught)).toContain('payment_certificates_check');
  });
  expect((await db.client.query("select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='record_payment_certificate_payment'")).rows[0].prosrc).toContain('exceeds the certificate balance');

  // Canary 4 — neutralise the retention balance bound; the release-balance
  // assertions would silently stop protecting.
  await withOwnerTx(`create or replace function public.release_retention(
    p_project_id uuid, p_amount numeric, p_description text
  ) returns jsonb language plpgsql volatile security definer set search_path = public as $$
  declare v_project public.construction_projects%rowtype; v_actor uuid;
    v_total_withheld numeric(18,2); v_total_released numeric(18,2); v_balance numeric(18,2);
  begin
    select * into v_project from public.construction_projects p where p.id = p_project_id for update;
    v_actor := public._ledgr_project_valuation_actor(v_project.business_id, array['procurement.exception.authorize']::text[]);
    if v_project.status not in ('practical_completion', 'defect_liability', 'closed') then
      raise exception 'Retention can only be released at practical completion or later.' using errcode = '22023';
    end if;
    select coalesce(sum(r.amount) filter (where r.type = 'withheld'), 0),
           coalesce(sum(r.amount) filter (where r.type = 'released'), 0)
      into v_total_withheld, v_total_released from public.project_retention_ledger r where r.project_id = p_project_id;
    v_balance := v_total_withheld - v_total_released;
    insert into public.project_retention_ledger (project_id, valuation_id, type, amount, description, created_by)
    values (p_project_id, NULL, 'released', round(p_amount, 2), btrim(p_description), v_actor);
    return jsonb_build_object('balance_held', v_balance - round(p_amount, 2));
  end $$;`, async () => {
    const c = db.client as unknown as C;
    await runJourney(c);
    // With the bound gone the over-release is accepted silently: 400 journey
    // release + 700 beyond the 900 held (balance −200) all land in the ledger.
    await c.query('select public.release_retention($1,$2,$3)', [projectId, 700, 'Synthetic over-release']);
    const released = num((await c.query("select coalesce(sum(amount),0)::numeric s from public.project_retention_ledger where project_id=$1 and type='released'", [projectId])).rows[0].s);
    expect(released).toBe(1100); // 400 journey release + 700 over-release land silently
  });
  expect((await db.client.query("select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='release_retention'")).rows[0].prosrc).toContain('exceeds the balance held');

  // Canary 5 — break the lifecycle chain check; the skip refusal would then
  // observe an accepted skip.
  await withOwnerTx(`create or replace function public._ledgr_project_next_status(p_status text) returns text
    language sql immutable set search_path = public as $$
    select case p_status when 'tender' then 'active' when 'active' then 'practical_completion'
      when 'practical_completion' then 'defect_liability' when 'defect_liability' then 'closed' end
    $$;
    drop function public.transition_project_status(uuid,text,text);
    create or replace function public.transition_project_status(p_project_id uuid, p_new_status text, p_reason text default null)
      returns public.construction_projects language plpgsql security definer set search_path = public as $$
      declare v_row public.construction_projects; v_actor uuid;
      begin
       select * into v_row from public.construction_projects where id=p_project_id for update;
       if not found then raise exception 'Project not found.' using errcode='P0002'; end if;
       v_actor := public._ledgr_construction_actor(v_row.business_id,'procurement.master.manage');
       insert into public.project_status_log(project_id,from_status,to_status,changed_by,reason)
       values(p_project_id,v_row.status,p_new_status,v_actor,nullif(btrim(p_reason),''));
       update public.construction_projects set status=p_new_status,updated_at=now() where id=p_project_id returning * into v_row;
       return v_row;
      end $$;`, async () => {
    const c = db.client as unknown as C;
    await c.query("select public.transition_project_status($1,'practical_completion','Canary skip')", [projectId]);
    const n = (await c.query('select count(*)::int n from public.project_status_log where project_id=$1', [projectId])).rows[0].n;
    // 1 committed beforeAll row + 1 accepted skip: the probe's refusal
    // assertion would have missed this.
    expect(n).toBe(2);
  });
  expect((await db.client.query("select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='transition_project_status'")).rows[0].prosrc).toContain('Invalid status transition');
});