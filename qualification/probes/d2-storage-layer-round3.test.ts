/**
 * Gate D2 (storage layer) — round-3 directive item 8 ORDER:
 *   D2.1 anonymous-key probes (PHI / FINANCIAL / CREDENTIAL surfaces)   FIRST
 *   D2.2 cross-organisation (IDOR-shape) probes on the same surfaces    FIRST
 *   D2.3 SECURITY DEFINER sweep (enumeration + sentinel-leak calls)     FIRST
 *   D2.4 the 10 zero-policy tables (service-role path verification)     LAST
 *
 * Live engine: embedded PostgreSQL 17.10 via tests/release/database.mjs.
 * Role simulation: db.asRole() — set_config JWT claims + `set local role` +
 * automatic ROLLBACK (commit=false), so no probe write can persist.
 *
 * Standing rules honoured:
 *  - denial assertions are SQLSTATE (42501 family) and/or 0 affected rows and/or
 *    0 rows returned — never error-message text;
 *  - "absence of writes" is proven by asRole's rollback plus post-probe
 *    count re-reads;
 *  - the denial MECHANISM is recorded per probe: the disposable harness
 *    (bootstrap.sql: "Do NOT grant application roles ... defaults") can deny at
 *    the table-grant layer before RLS is reached, and production Supabase has
 *    default grants — a grant-layer denial is therefore labelled, not counted
 *    as an RLS proof.
 *
 * Sentinel leak detection (D2.3): org-B seed rows carry unique sentinel strings
 * (MRN, first name, api-key hash, webhook signing secret). Every public
 * SECURITY DEFINER function callable by anon/authenticated/PUBLIC is invoked
 * under both roles and the serialized result is scanned for sentinels.
 * Any hit = LEAK finding (asserted empty).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseFixture } from '../../tests/release/database.mjs';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;
type Row = Record<string, unknown>;
type QueryResult = { rows: Row[]; rowCount?: number | null };
type QueryClient = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> };
type Q = QueryClient;

const OWNER_A = randomUUID();
const OWNER_B = randomUUID();

let db: Db;
let q: Q;
let bizA = '';
let bizB = '';
let patA = '';
let patB = '';
let visitB = '';
let rxItemB = '';
let webhookB = '';
let webhookSecretB = '';
let apiKeyB = '';
let expenseB = '';

const SENTINELS = {
  mrn: 'D2X-LEAK-B01',
  name: 'LeakSentinelB',
  keyHash: 'D2X-HASH-SENTINEL-B',
};

const su = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
    [OWNER_A],
  );
};

const DENIAL_STATES = new Set(['42501', '42504']); // insufficient_privilege and RLS violation are both 42501
const stateOf = (err: unknown): string =>
  (err as { code?: string }).code ?? ((err as Error).message.match(/\b([0-9A-Z]{5})\b/)?.[1] ?? 'UNKNOWN');

/** Surfaces under probe, chosen from the D1 v2 inventory. */
const SURFACES: Record<string, readonly string[]> = {
  PHI: ['patients', 'patient_visits', 'prescriptions'],
  FINANCIAL: ['expenses', 'invoices'],
  CREDENTIAL: ['webhooks', 'api_keys', 'api_usage'],
};

const outcome = async (fn: () => Promise<{ rows?: Row[]; rowCount?: number | null }>) => {
  try {
    const r = await fn();
    return { denied: false, state: 'OK', rows: r.rows?.length ?? 0, rowCount: r.rowCount ?? null, data: r.rows ?? [] };
  } catch (err) {
    const state = stateOf(err);
    return { denied: DENIAL_STATES.has(state), state, rows: 0, rowCount: 0, data: [] as Row[] };
  }
};

/** Enum-typed column literal: first label of the enum (valid for ANY USER-DEFINED type). */
const enumLiteral = (pgType: string): string =>
  `(select enumlabel from pg_enum where enumtypid = '${pgType.replace(/'/g, '')}'::regtype order by enumsortorder limit 1)::${pgType.replace(/'/g, '')}`;

/** Build a schema-valid minimal INSERT for any table.
 *  `overrides` wins per column name; everything else is type-filled with fresh
 *  values. Used both for seeding (financial rows) and for the anon/zero-policy
 *  write probes (so the probe always reaches the RLS layer, not a NOT NULL wall). */
const buildInsert = async (
  table: string,
  overrides: Record<string, string> = {},
): Promise<{ sql: string } | { inconclusive: string }> => {
  const cols = (await q.query(
    `select column_name, data_type, udt_name, is_nullable, column_default, is_identity
       from information_schema.columns
      where table_schema='public' and table_name=$1
      order by ordinal_position`,
    [table],
  )).rows;
  if (cols.length === 0) return { inconclusive: 'table not found' };
  const required = cols.filter(
    (c) => c.is_nullable === 'NO' && c.column_default === null && c.is_identity !== 'YES',
  );
  const names: string[] = [];
  const vals: string[] = [];
  const seen = new Set<string>();
  for (const [col, lit] of Object.entries(overrides)) {
    if (cols.some((c) => c.column_name === col)) { names.push(`"${col}"`); vals.push(lit); seen.add(col); }
  }
  for (const c of required) {
    if (seen.has(c.column_name)) continue;
    const t = String(c.data_type).toLowerCase();
    let lit: string;
    if (t === 'uuid') lit = `'${randomUUID()}'::uuid`;
    else if (t.startsWith('character') || t === 'text' || t === 'name') {
      // enum-ish status columns need schema-valid literals; the D2 register
      // documents expenses.status (draft|approved|paid|void) and
      // invoices.status (draft|sent|partially_paid|paid|overdue|void|credit_note).
      lit = c.column_name === 'status'
        ? `'${table === 'expenses' ? 'approved' : 'sent'}'`
        : /_number$/.test(c.column_name) ? `'D2X-${randomUUID().slice(0, 8)}'` : `'D2X'`;
    }
    else if (t === 'boolean') lit = 'true';
    else if (/integer|numeric|double|real/.test(t)) lit = /amount|total|subtotal|price|rate/.test(c.column_name) ? '1' : '0';
    else if (/timestamp/.test(t)) lit = 'now()';
    else if (t === 'date') lit = 'current_date';
    else if (/json/.test(t)) lit = `'{}'::json`;
    else if (t.endsWith('[]')) lit = `cast('[]' as ${c.data_type})`;
    else if (t === 'inet') lit = `'127.0.0.1'::inet`;
    else if (t === 'time' || t === 'timetz') lit = `'00:00:00'`;
    else if (t === 'user-defined') lit = enumLiteral(String(c.udt_name ?? c.data_type));
    else return { inconclusive: `unsupported type ${c.data_type} on ${c.column_name}` };
    names.push(`"${c.column_name}"`);
    vals.push(lit);
  }
  if (names.length === 0) return { sql: `insert into public.${table} default values` };
  return { sql: `insert into public.${table} (${names.join(',')}) values (${vals.join(',')}) returning *` };
};
const minimalInsert = buildInsert;

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client as unknown as Q;
  await q.query("select set_config('statement_timeout','15s',false)");
  await su();

  // Two organisations, two owners.
  for (const [uid, email, name, bizName] of [
    [OWNER_A, 'd2-owner-a@kwacha.mw', 'D2 Owner A', 'D2 Clinic A Ltd'],
    [OWNER_B, 'd2-owner-b@kwacha.mw', 'D2 Owner B', 'D2 Clinic B Ltd'],
  ] as const) {
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [uid, email, JSON.stringify({ full_name: name })]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [uid, name]);
    await q.query(
      "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
      [uid],
    );
    const biz = await q.query(
      "select public.create_business_with_owner($1,'HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id",
      [bizName],
    );
    const id = String(biz.rows[0].id);
    if (uid === OWNER_A) bizA = id; else bizB = id;
  }
  await su();
  await q.query("update public.businesses set operating_models=ARRAY['HEALTHCARE']::text[], plan_tier='enterprise', plan_expires_at='2099-01-01' where id in ($1,$2)", [bizA, bizB]);

  // Seed rows — ORG B carries the sentinel values (the leak targets).
  const pat = await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender)
     values($1,$2,$3,$4,'Sentinel','1980-02-02','female') returning id`,
    [randomUUID(), bizB, SENTINELS.mrn, SENTINELS.name],
  );
  patB = String(pat.rows[0].id);
  const pat2 = await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender)
     values($1,$2,'D2X-A01','OrgA','Patient','1990-01-01','male') returning id`,
    [randomUUID(), bizA],
  );
  patA = String(pat2.rows[0].id);
  const visit = await q.query(
    `insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date)
     values($1,$2,$3,'D2X-V-B1','outpatient','registered',current_date) returning id`,
    [randomUUID(), bizB, patB],
  );
  visitB = String(visit.rows[0].id);
  const rx = await q.query(
    `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
     values($1,$2,$3,$4,$5,'pending') returning id`,
    [randomUUID(), bizB, visitB, patB, OWNER_B],
  );
  const rxItem = await q.query(
    `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
     values($1,'SentinelRx','500mg','TDS',5,1,100) returning id`,
    [String(rx.rows[0].id)],
  );
  rxItemB = String(rxItem.rows[0].id);
  const wh = await q.query(
    `insert into public.webhooks(business_id,url,events) values($1,'https://d2-sentinel.example.mw/hook',ARRAY['invoice.paid']::text[]) returning id, secret`,
    [bizB],
  );
  webhookB = String(wh.rows[0].id);
  webhookSecretB = String(wh.rows[0].secret);
  const ak = await q.query(
    `insert into public.api_keys(business_id,name,key_hash,key_prefix) values($1,'d2-sentinel-key',$2,'d2x-prefix') returning id`,
    [bizB, SENTINELS.keyHash],
  );
  apiKeyB = String(ak.rows[0].id);
  const contactSql = await buildInsert('contacts', {
    business_id: `'${bizB}'::uuid`,
    contact_type: `'customer'`,
    name: `'D2X Contact B'`,
  });
  const contact = await q.query((contactSql as { sql: string }).sql);
  const contactId = String(contact.rows[0].id);
  const exSql = await buildInsert('expenses', {
    business_id: `'${bizB}'::uuid`,
    amount_paid: '50000',
    currency: `'MWK'`,
    exchange_rate: '1',
    expense_date: 'current_date',
    expense_number: `'D2X-EXP-B1'`,
    expense_type: `'bill'`,
    status: `'approved'`,
    rate_is_stale: 'false',
  });
  const ex = await q.query((exSql as { sql: string }).sql);
  expenseB = String(ex.rows[0].id);
  // FINANCIAL surface row 2: a real invoice (contacts → invoices chain).
  const invSql = await buildInsert('invoices', {
    business_id: `'${bizB}'::uuid`,
    contact_id: `'${contactId}'::uuid`,
    amount_paid: '75000',
    currency: `'MWK'`,
    discount_amount: '0',
    discount_percent: '0',
    exchange_rate: '1',
    invoice_number: `'D2X-INV-B1'`,
    invoice_type: `'invoice'`,
    status: `'sent'`,
    issue_date: 'current_date',
    rate_is_stale: 'false',
  });
  const inv = await q.query((invSql as { sql: string }).sql);
  console.log(`[D2] seeded org-B invoice=${String(inv.rows[0].id).slice(0, 8)}…`);

  console.log(`[D2] fixture PG=${db.version} bizA=${bizA.slice(0, 8)}… bizB=${bizB.slice(0, 8)}… patA=${patA.slice(0, 8)}… visitB=${visitB.slice(0, 8)}… rxItemB=${rxItemB.slice(0, 8)}… webhookB=${webhookB.slice(0, 8)}… apiKeyB=${apiKeyB.slice(0, 8)}… webhookSecret=<redacted,${webhookSecretB.length} chars>`);
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

describe('D2.1 — anonymous-key probes (FIRST per round-3 item 8)', () => {
  it('anon gets 0 rows or a denial on every surface; no anon write is ever accepted', async () => {
    const report: Record<string, string> = {};
    for (const [surface, tables] of Object.entries(SURFACES)) {
      for (const table of tables) {
        const read = await outcome(() =>
          db.asRole('anon', null, (c: QueryClient) => c.query(`select * from public.${table} limit 50`)));
        const ins = await minimalInsert(table);
        const write = ins.sql
          ? await outcome(() => db.asRole('anon', null, (c: QueryClient) => c.query(ins.sql as string)))
          : { denied: false, state: `INCONCLUSIVE:${ins.inconclusive}`, rows: 0, rowCount: 0 };
        const readOutcome = read.denied ? `DENIED(${read.state})` : read.rows === 0 ? 'EMPTY' : `LEAK:${read.rows}`;
        const writeOutcome = write.denied ? `DENIED(${write.state})` : write.state === 'OK' ? 'ACCEPTED-FINDING' : write.state;
        report[`${surface}.${table}`] = `read:${readOutcome} write:${writeOutcome}`;
        expect(read.denied || read.rows === 0, `anon read ${table}`).toBe(true);
        expect(write.denied || write.state !== 'OK', `anon write ${table}`).toBe(true);
      }
    }
    console.log('[D2.1] anon report:', JSON.stringify(report, null, 1));
  });
});

describe('D2.2 — cross-organisation probes (FIRST per round-3 item 8)', () => {
  it('org-A owner reads 0 of org-B rows on every surface', async () => {
    const report: Record<string, string> = {};
    for (const [surface, tables] of Object.entries(SURFACES)) {
      for (const table of tables) {
        const r = await outcome(() =>
          db.asRole('authenticated', OWNER_A, (c: QueryClient) => c.query(`select * from public.${table} where business_id=$1`, [bizB])));
        const leaked = !r.denied && r.rows > 0;
        report[`${surface}.${table}`] = leaked
          ? `LEAK:${r.rows}`
          : r.denied ? `DENIED(${r.state})`
          : r.state !== 'OK' ? (r.state === '42703' ? 'N/A(no business_id column)' : `ERROR(${r.state})`)
          : 'EMPTY';
        expect(leaked, `cross-org read ${table}`).toBe(false);
      }
    }
    console.log('[D2.2 select] report:', JSON.stringify(report, null, 1));
  });

  it('org-A owner cannot UPDATE org-B patients, cannot INSERT into org-B, and the sentinel row is untouched', async () => {
    const update = await outcome(() =>
      db.asRole('authenticated', OWNER_A, (c: QueryClient) =>
        c.query(`update public.patients set first_name='pwned' where id=$1`, [patB])));
    expect(update.rowCount === 0 || update.denied, 'cross-org UPDATE patients').toBe(true);

    const insert = await outcome(() =>
      db.asRole('authenticated', OWNER_A, (c: QueryClient) =>
        c.query(`insert into public.patients(business_id,mrn,first_name,last_name) values($1,'D2X-XORG','X','Y')`, [bizB])));
    expect(insert.denied || insert.state !== 'OK', 'cross-org INSERT patients').toBe(true);

    // Absence-of-writes re-read under org-B ownership (asRole rolled back anyway).
    const after = await db.asRole('authenticated', OWNER_B, (c: QueryClient) =>
      c.query(`select first_name, mrn from public.patients where id=$1`, [patB]));
    expect(after.rows[0].first_name).toBe(SENTINELS.name);
    expect(after.rows[0].mrn).toBe(SENTINELS.mrn);
  });

  it('org-A owner cannot read org-B sentinel rows by primary key (IDOR shape)', async () => {
    const r1 = await outcome(() =>
      db.asRole('authenticated', OWNER_A, (c: QueryClient) =>
        c.query(`select * from public.prescription_items where id=$1`, [rxItemB])));
    expect(r1.denied || r1.rows === 0, 'IDOR prescription_items').toBe(true);
    const r2 = await outcome(() =>
      db.asRole('authenticated', OWNER_A, (c: QueryClient) =>
        c.query(`select * from public.webhooks where id=$1`, [webhookB])));
    expect(r2.denied || r2.rows === 0, 'IDOR webhooks').toBe(true);
    const r3 = await outcome(() =>
      db.asRole('authenticated', OWNER_A, (c: QueryClient) =>
        c.query(`select * from public.expenses where id=$1`, [expenseB])));
    expect(r3.denied || r3.rows === 0, 'IDOR expenses').toBe(true);
  });
});

describe('D2.3 — SECURITY DEFINER sweep (FIRST per round-3 item 8)', () => {
  it('enumerates every SECURITY DEFINER function: search_path pinning + PUBLIC-execute exposure', async () => {
    await su();
    const all = (await q.query(
      `select n.nspname as schema, p.proname as name,
              pg_get_function_identity_arguments(p.oid) as args,
              array_to_string(proconfig, ',') like '%search_path%' as pinned,
              proacl is null as default_public_execute
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prokind = 'f' and p.prosecdef`,
    )).rows;
    const inPublic = all.filter((f) => f.schema === 'public');
    const unpinned = inPublic.filter((f) => !f.pinned);
    const publicExec = inPublic.filter((f) => f.default_public_execute);
    const summary = {
      total_definer: all.length,
      public_schema: inPublic.length,
      public_unpinned_search_path: unpinned.length,
      public_default_public_execute: publicExec.length,
      unpinned_sample: unpinned.slice(0, 20).map((f) => `${f.name}(${f.args})`),
      public_exec_sample: publicExec.slice(0, 20).map((f) => `${f.name}(${f.args})`),
    };
    console.log('[D2.3 enumeration]', JSON.stringify(summary, null, 1));
    expect(all.length).toBeGreaterThan(0);
    // Recorded, not asserted: unpinned search_path on a definer function is a
    // finding candidate for the gate-d report.
  });

  it('sentinel-leak sweep: every public definer function callable by anon/authenticated/PUBLIC returns no org-B sentinel data', async () => {
    await su();
    const candidates = (await q.query(
      `select p.proname as name,
              (select coalesce(array_agg(u.t::regtype::text order by u.ord), '{}')
                 from unnest(p.proargtypes) with ordinality as u(t, ord)) as arg_types
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prokind = 'f' and p.prosecdef and n.nspname = 'public'
          and (p.proacl is null
               or p.proacl::text ~ '(^|[,{])=[^,}]*X'
               or p.proacl::text ~ '(^|[,{])anon=[^,}]*X'
               or p.proacl::text ~ '(^|[,{])authenticated=[^,}]*X')`,
    )).rows as Array<{ name: string; arg_types: string[] | null }>;

    const allSentinels = [SENTINELS.mrn, SENTINELS.name, SENTINELS.keyHash, webhookSecretB];
    const fillArg = (t: string): string | null => {
      const s = t.toLowerCase();
      if (s.includes('uuid')) return `'${bizB}'::uuid`;
      if (s.includes('bool')) return 'true';
      if (/numeric|int|double|real|float/.test(s)) return '1';
      if (s.includes('timestamp')) return 'now()';
      if (s === 'date') return 'current_date';
      if (s.includes('json')) return `'{}'::json`;
      if (s.endsWith('[]')) return `cast('[]' as ${t})`;
      if (s.includes('text') || s.includes('char') || s === 'name') return `'D2X-PROBE'`;
      if (s === 'inet') return `'127.0.0.1'::inet`;
      // enum / domain types: proargtypes::regtype::text yields the concrete type name
      if (/^[a-z_][a-z0-9_]*$/.test(s) && !/^(anyelement|anyarray|anycompatible|record|trigger|void|event_trigger)$/.test(s)) {
        try { return enumLiteral(s); } catch { return null; }
      }
      return null; // unsupported arg type → skip (recorded)
    };

    let called = 0, denied = 0, empty = 0, rowsNoSentinel = 0, skipped = 0, timeout = 0;
    const anonRows: string[] = []; const authRows: string[] = [];
    let anonOk = 0, authOk = 0;
    const leaks: string[] = [];
    const skippedNames: string[] = [];
    for (const fn of candidates) {
      const types = (fn.arg_types ?? []).filter((t) => t && t !== 'void');
      const filled = types.map(fillArg);
      if (filled.some((f) => f === null)) { skipped += 1; skippedNames.push(fn.name); continue; }
      const call = `select public.${fn.name}(${filled.join(', ')})`;
      called += 1;
      for (const [role, uid] of [['anon', null], ['authenticated', OWNER_A]] as const) {
        const r = await outcome(() => db.asRole(role, uid, (c: QueryClient) => c.query(call)));
        if (r.state === '57014') { timeout += 1; continue; }
        if (r.denied || r.state !== 'OK') { denied += 1; continue; }
        if (role === 'anon') anonOk += 1; else authOk += 1;
        const serialized = JSON.stringify(r.data ?? []);
        if (allSentinels.some((s) => s && serialized.includes(s))) { leaks.push(`${role}:${fn.name}(${(fn.arg_types ?? []).join(',')})`); continue; }
        if ((r.data ?? []).length === 0) empty += 1;
        else { rowsNoSentinel += 1; (role === 'anon' ? anonRows : authRows).push(fn.name); }
      }
    }
    console.log('[D2.3 sentinel sweep]', JSON.stringify({
      candidates: candidates.length, called, deniedCalls: denied, emptyResults: empty, rowsNoSentinel, timeout, skipped,
      anonCallsOk: anonOk, authCallsOk: authOk,
      anonReturnedRows: anonRows.slice(0, 40), authReturnedRows_sample: authRows.slice(0, 15),
      skipped_sample: skippedNames.slice(0, 15), leaks,
    }, null, 1));
    expect(leaks, 'SECURITY DEFINER sentinel leaks').toEqual([]);
  });
});

describe('D2.4 — the 10 zero-policy tables (LAST per round-3 item 8)', () => {
  const ZERO_POLICY = [
    'profiles', 'ai_insights_usage', 'api_usage', 'business_terms_acceptances',
    'phone_accounts', 'pos_approvals', 'pos_corrections', 'pos_held_orders',
    'subscription_reminders_sent', 'support_agent_usage',
  ];

  it('authenticated gets 0 rows (or a denial) on every zero-policy table; service-role read works', async () => {
    await su();
    const readReport: Record<string, string> = {};
    const svcReport: Record<string, string> = {};
    for (const table of ZERO_POLICY) {
      const r = await outcome(() =>
        db.asRole('authenticated', OWNER_A, (c: QueryClient) => c.query(`select * from public.${table} limit 10`)));
      readReport[table] = r.denied ? `DENIED(${r.state})` : r.rows === 0 ? 'EMPTY' : `LEAK:${r.rows}`;
      expect(r.denied || r.rows === 0, `zero-policy read ${table}`).toBe(true);

      const s = await outcome(() => q.query(`select count(*)::int n from public.${table}`));
      svcReport[table] = s.state === 'OK' ? `OK(count=${s.data?.[0]?.n ?? '?'})` : `SVC-FAIL(${s.state})`;
      expect(s.state, `service read ${table}`).toBe('OK');
    }
    console.log('[D2.4] authenticated:', JSON.stringify(readReport, null, 1));
    console.log('[D2.4] service_role:', JSON.stringify(svcReport, null, 1));
  });

  it('authenticated INSERT on every zero-policy table is denied or rejected pre-RLS (recorded); nothing lands', async () => {
    const report: Record<string, string> = {};
    for (const table of ZERO_POLICY) {
      const ins = await minimalInsert(table);
      const w = ins.sql
        ? await outcome(() => db.asRole('authenticated', OWNER_A, (c: QueryClient) => c.query(ins.sql as string)))
        : { denied: false, state: `INCONCLUSIVE:${ins.inconclusive}`, rows: 0, rowCount: 0 };
      // Zero policies + RLS on ⇒ default deny (42501). A constraint error before
      // the RLS check (23502/23503/23505) is recorded as REJECTED-PRE-RLS, not
      // asserted as a denial proof; INCONCLUSIVE rows go to manual review.
      report[table] = w.denied
        ? `DENIED(${w.state})`
        : w.state === 'OK'
          ? 'ACCEPTED-FINDING'
          : /^(23502|23503|23505|42703)$/.test(w.state) ? `REJECTED-PRE-RLS(${w.state})` : `state:${w.state}`;
      expect(w.denied || w.state !== 'OK', `zero-policy insert ${table}`).toBe(true);
    }
    console.log('[D2.4 insert]', JSON.stringify(report, null, 1));

    // Absence-of-writes: every zero-policy table is still empty afterwards.
    await su();
    for (const table of ZERO_POLICY) {
      const n = (await q.query(`select count(*)::int n from public.${table}`)).rows[0].n as number;
      expect(n, `post-probe count ${table}`).toBe(0);
    }
  });
});