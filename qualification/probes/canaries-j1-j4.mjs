/**
 * Gate J canaries J1 + J4 — run in the Gate A session (test-plan §Gate J:
 * "each canary runs alongside its owning gate"; Gate A exercises the RLS class
 * via A.2 and the sequence class via A.5, so both must be canary-backed).
 *
 * Both canaries run ENTIRELY inside one disposable embedded-PG fixture
 * (tests/release/database.mjs). NOTHING in the repository is seeded, modified,
 * or removed — the plan's "seeded then removed within the session, diff-proven"
 * is satisfied a fortiori (zero repo mutations; `git status` proof trivially).
 *
 * J1 — RLS/ACL escalation class (DEF-02/14/16). Detection-capable seed:
 *   the plan's literal "drop one RLS policy" cannot fail an unauthorized-read
 *   check, because in PostgreSQL dropping a permissive policy only TIGHTENS
 *   access (RLS with zero policies denies all). The detection-capable
 *   equivalent is to ADD an over-broad permissive policy: an unauthorized
 *   cross-business read must then SUCCEED — i.e., the gate's denial probe
 *   FAILS. Sequence: baseline deny → seed over-broad policy → leak observed
 *   (canary caught) → drop policy → deny again (restored green).
 *
 * J4 — sequence/numbering authority class (DEF-16, migration
 *   20270115000000). The three healthcare sequence RPCs (next_specimen_barcode
 *   / next_claim_number / next_admission_number) share the guard function
 *   can_access_healthcare_station(uuid, text). Seed: replace that one guard
 *   with `return true` (guard disabled). Baseline: unauthorized viewer gets
 *   42501. Seeded: the same call must now RETURN a barcode — the gate's
 *   denial probe FAILS. Restore: re-apply the original definition captured via
 *   pg_get_functiondef → 42501 again (restored green).
 *
 * Exit code: 0 only if BOTH canaries (a) detected their seeded defect and
 * (b) restored to green. Any silent pass → exit 1 and a SILENT-PASS line.
 * Run: LEDGR_TEST_ENV=local node qualification/probes/canaries-j1-j4.mjs
 */
import { createDatabaseFixture } from '../../tests/release/database.mjs';

const OWNER_A = '16000000-0000-4000-8000-0000000000a1';
const OWNER_B = '16000000-0000-4000-8000-0000000000b2'; // foreign principal (business B only)
const VIEWER  = '16000000-0000-4000-8000-0000000000c3'; // business A member, role=viewer, no clinical_role

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
async function sql(db, role, uid, text, values = []) {
  return db.asRole(role, uid, text, values, false);
}
async function expectDenial(db, role, uid, text, values, label) {
  try {
    const r = await sql(db, role, uid, text, values);
    return { denied: false, label, detail: JSON.stringify(r.rows?.[0] ?? null).slice(0, 120) };
  } catch (e) {
    return { denied: true, code: e.code ?? 'unknown', label };
  }
}

const db = await createDatabaseFixture();
const q = db.client;
try {
  /* ── shared seeding (superuser session) ── */
  for (const [id, email] of [[OWNER_A, 'canary-a@example.invalid'], [OWNER_B, 'canary-b@example.invalid'], [VIEWER, 'canary-v@example.invalid']]) {
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [id, email, JSON.stringify({ full_name: 'Canary' })]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict (id) do nothing', [id, 'Canary']);
  }
  // create_business_with_owner requires auth.uid() — set the claim as the fixture does (fixtures.ts:73)
  await q.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER_A]);
  const bizA = String((await q.query("select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id", [OWNER_A])).rows[0].id);
  await q.query("select set_config('request.jwt.claim.sub',$1,false)", [OWNER_B]);
  const bizB = String((await q.query("select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id", [OWNER_B])).rows[0].id);
  await q.query("select set_config('request.jwt.claim.sub','',false)");
  await q.query("insert into public.contacts(business_id,name,contact_type,is_active,wht_exempt) values($1,'Canary Customer','customer',true,false)", [bizA]);
  await q.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'viewer',true)", [bizA, VIEWER]);
  console.log(`[seed] bizA=${bizA} bizB=${bizB} PG=${db.version} migrations=${db.migrations.length}`);

  /* ═══ J1 — RLS over-broad-policy canary on public.contacts ═══ */
  console.log('\n== J1 RLS canary (class: RLS/ACL escalation, DEF-02/14/16) ==');
  const j1probe = () => sql(db, 'authenticated', OWNER_B, 'select count(*)::int n from public.contacts where business_id=$1', [bizA]);
  let r = (await j1probe()).rows[0];
  check('J1.baseline foreign read of bizA contacts is denied by RLS', r.n === 0, `count=${r.n}`);
  await q.query('create policy canary_overbroad_j1 on public.contacts as permissive for select to authenticated using (true)');
  r = (await j1probe()).rows[0];
  check('J1.seeded leak OBSERVED (over-broad policy lets foreign principal read — gate probe would FAIL here)', r.n === 1, `count=${r.n} (expected leak 1; 0 would mean SILENT PASS)`);
  await q.query('drop policy canary_overbroad_j1 on public.contacts');
  r = (await j1probe()).rows[0];
  check('J1.restored deny (policy dropped, RLS re-hides)', r.n === 0, `count=${r.n}`);

  /* ═══ J4 — sequence-RPC guard-disabled canary ═══ */
  console.log('\n== J4 sequence canary (class: sequence/numbering authority, DEF-16) ==');
  const seqCall = 'select public.next_specimen_barcode($1) as v';
  const origDef = (await q.query("select pg_get_functiondef('public.can_access_healthcare_station(uuid, text)'::regprocedure) d")).rows[0].d;
  check('J4.original guard definition captured', typeof origDef === 'string' && origDef.includes('can_access_healthcare_station'), `${origDef.length} chars`);
  let d = await expectDenial(db, 'authenticated', VIEWER, seqCall, [bizA], 'J4.baseline');
  check('J4.baseline viewer without lab_station_write is DENIED 42501', d.denied && d.code === '42501', d.denied ? d.code : `NOT DENIED: ${d.detail}`);
  await q.query(`create or replace function public.can_access_healthcare_station(p_business_id uuid, p_station text)
returns boolean language plpgsql stable security definer set search_path = public
as $fn$ begin return true; end; $fn$;`);
  d = await expectDenial(db, 'authenticated', VIEWER, seqCall, [bizA], 'J4.seeded');
  check('J4.seeded guard-disabled leak OBSERVED (RPC returns a barcode — gate probe would FAIL here)', !d.denied, d.denied ? `still denied ${d.code}: ${d.detail}` : `returned ${d.detail}`);
  await q.query(origDef); // re-apply the captured original definition
  d = await expectDenial(db, 'authenticated', VIEWER, seqCall, [bizA], 'J4.restored');
  check('J4.restored deny (original guard re-applied)', d.denied && d.code === '42501', d.denied ? d.code : `NOT DENIED: ${d.detail}`);

  console.log(`\nCANARY_RESULT ${failures === 0 ? 'BOTH_CANARIES_DETECTED_AND_RESTORED' : `SILENT_PASS_OR_RESTORE_FAILURE count=${failures}`}`);
} finally {
  await db.cleanup();
}
process.exit(failures === 0 ? 0 : 1);