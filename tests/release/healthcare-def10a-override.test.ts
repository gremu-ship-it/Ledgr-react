/**
 * Round-3 directive item 1 (DEF-10a) — live-PG enforcement classification for
 * the prescription allergy/interaction safety override (WP-07, P0).
 *
 * Scope note (honest boundary): `saveVisitPrescription` persists through the
 * supabase-js client (PostgREST over HTTP). The release harness deliberately
 * disables the network (`tests/release/setup.ts` stubs fetch to throw), so the
 * end-to-end service write is NOT executable here — and a shim standing in for
 * PostgREST would be prohibited (shim-only = NOT VERIFIED). What IS executable
 * and what this spec proves, all against production code and the real fixture
 * engine (embedded PostgreSQL 17.10):
 *
 *  1. CLIENT GUARD LOGIC — `assertPrescriptionSafetyConfirmed`
 *     (src/services/healthcareService.ts:575, exported, pure): the exact guard
 *     `saveVisitPrescription` invokes before any write (:1427). Exercised with
 *     the real allergy cross-reactivity catalogue and the real interaction
 *     rules (warfarin + ibuprofen = major).
 *
 *  2. SERVER-SIDE ENFORCEMENT — DEF-10a is now enforced by the DATABASE
 *     (migration `20270129000000_healthcare_prescription_safety_guard.sql`,
 *     Stage-1 item 3, principal directive 2026-12-04): four server-owned audit
 *     columns on `prescriptions`, a PLACEHOLDER rule catalogue marked PENDING
 *     CLINICAL APPROVAL (mirrors the healthcareService.ts ALLERGY_CLASSES /
 *     DRUG_INTERACTION_RULES lists), and three guarded triggers — confirmation
 *     stamper/validator, medication-line gate, dispense gate. The round-3
 *     raw-SQL bypass (unconfirmed allergy-conflicting INSERT, SQLSTATE 00000,
 *     no audit trail) is now REFUSED with SQLSTATE P0001, and every override
 *     leaves a server-stamped audit trail (actor from auth.uid(), clock,
 *     justification, warning snapshot).
 *
 *     These assertions were INVERTED in the same change that added the guard,
 *     per the standing rule recorded in the old header ("tests 5–7 go RED and
 *     the defect register must be updated in the same change"): findings-health.md
 *     HEALTH-002/DEF-10a carries the flip record. The client guard tests (1–5)
 *     are unchanged — the UI guard still runs first.
 *
 * Denial assertions follow the standing rule: SQLSTATE + absence of writes
 * (the client-guard denials throw in TypeScript; their database-side proof is
 * the zero-row assertion on `prescriptions`).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
// Production guard code, imported unmodified (no shim, no mock).
import { assertPrescriptionSafetyConfirmed } from '../../src/services/healthcareService';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const OWNER = randomUUID();
const CLINICIAN = randomUUID();
const PATIENT = randomUUID();

let db: Db;
let q: Db['client'];
let business = '';
let visitSeq = 0;

const su = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
    [OWNER],
  );
};
const asClinician = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','authenticated',false)",
    [CLINICIAN],
  );
};
const sqlStateOf = (err: unknown): string =>
  (err as { code?: string }).code ??
  ((err as Error).message.match(/\b([0-9A-Z]{5})\b/)?.[1] ?? 'UNKNOWN');

/** Seed a fresh visit for the allergic patient; returns its id. */
const newVisit = async (): Promise<string> => {
  const visitId = randomUUID();
  visitSeq += 1;
  await q.query(
    `insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date)
     values($1,$2,$3,$4,'outpatient','registered',current_date)`,
    [visitId, business, PATIENT, `DEF10A-V-${visitSeq}`],
  );
  return visitId;
};

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client;
  await su();
  for (const [id, email, name] of [
    [OWNER, 'def10a-owner@kwacha.mw', 'DEF-10A Owner'],
    [CLINICIAN, 'def10a-clinician@kwacha.mw', 'DEF-10A Clinician'],
  ] as const) {
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [
      id, email, JSON.stringify({ full_name: name }),
    ]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, name]);
  }
  await q.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id",
    ['DEF-10A Clinic Ltd'],
  ).then((r: { rows: Array<{ id: string }> }) => { business = String(r.rows[0].id); });
  await su();
  // create_business_with_owner already inserted the OWNER membership row.
  // Mirrors healthcare-rbac-rls.test.ts seeding for an assigned clinical role:
  // base 'viewer' + clinical_role 'clinician' retains clinical station access.
  await q.query(
    "insert into public.business_users(business_id,user_id,role,clinical_role,is_active) values($1,$2,'viewer','clinician',true)",
    [business, CLINICIAN],
  );
  // Documented penicillin allergy — same ALLERGY_CLASSES group as amoxicillin
  // (healthcareService.ts:418), so the conflict is guaranteed, not heuristic.
  await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender,allergies)
     values($1,$2,'DEF10A-0001','Test','Patient',date '1990-01-01','female',ARRAY['Penicillin'])`,
    [PATIENT, business],
  );
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

describe('DEF-10a — prescription safety override: client guard + server-side classification (live PG)', () => {
  it('guard: unacknowledged allergy conflict (penicillin × amoxicillin) throws', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin'], { patientAllergies: ['Penicillin'] }),
    ).toThrow(/Allergy conflict detected/i);
  });

  it('guard: unacknowledged major interaction (warfarin × ibuprofen) throws', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Warfarin', 'Ibuprofen'], {}),
    ).toThrow(/Drug interaction conflict detected/i);
  });

  it('guard: acknowledged allergy warning WITHOUT a reason still throws — the justification is mandatory (DEF-10a core fix)', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin'], {
        patientAllergies: ['Penicillin'],
        allergyConfirmed: true,
      }),
    ).toThrow(/override justification is required/i);
  });

  it('guard: acknowledged + ≥3-char reason produces the [Safety Override Confirmed] summary; empty reason throws first', () => {
    const base = { patientAllergies: ['Penicillin'], allergyConfirmed: true };
    expect(() => assertPrescriptionSafetyConfirmed(['Amoxicillin'], { ...base, overrideReason: '  ' })).toThrow(
      /override justification is required/i,
    );
    const out = assertPrescriptionSafetyConfirmed(['Amoxicillin'], {
      ...base,
      overrideReason: 'Documented alternative unavailable; dermatology advised',
    });
    expect(out.overrideSummary).toContain('[Safety Override Confirmed]');
    expect(out.overrideSummary).toMatch(/penicillin/i); // allergen is normalised to lowercase in the flag
    expect(out.overrideSummary).toContain('Reason:');

    // Interaction-only path: confirmation + reason yields an Interaction flag.
    const interaction = assertPrescriptionSafetyConfirmed(['Warfarin', 'Ibuprofen'], {
      interactionConfirmed: true,
      overrideReason: 'Bleeding risk discussed and monitored',
    });
    expect(interaction.overrideSummary).toContain('[Safety Override Confirmed]');
    expect(interaction.overrideSummary).toContain('Interaction:');
  });

  it('guard: no allergy, no interaction → no warnings, no summary (clean prescription untouched)', () => {
    const out = assertPrescriptionSafetyConfirmed(['Paracetamol'], { patientAllergies: ['Penicillin'] });
    expect(out.allergyWarnings).toHaveLength(0);
    expect(out.interactionWarnings).toHaveLength(0);
    expect(out.overrideSummary).toBeNull();
  });

  it('SERVER-SIDE: raw SQL clinician write of an allergy-conflicting line is REFUSED (P0001); the confirmed-override path succeeds with a server audit trail, and a stale confirmation cannot dispense', async () => {
    // The round-3 bypass, re-run: the unconfirmed conflicting INSERT must now
    // raise. Then the legitimate path: confirmation (server-stamped actor +
    // justification) → lines → stale snapshot refused at dispensing → re-stamp
    // after the final set → dispensing allowed.
    const visitId = await newVisit();
    await asClinician();
    const prescriptionId = randomUUID();
    await q.query(
      `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
       values($1,$2,$3,$4,$5,'pending')`,
      [prescriptionId, business, visitId, PATIENT, CLINICIAN],
    );

    let state = '00000';
    let message = '';
    try {
      await q.query(
        `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
         values($1,'Amoxicillin','500mg','TDS',5,10,250)`,
        [prescriptionId],
      );
    } catch (err) {
      state = sqlStateOf(err);
      message = (err as Error).message;
    }
    expect(state).toBe('P0001');
    expect(message).toMatch(/DEF-10a guard/);
    await su();
    const itemsAfterBlocked = (await q.query(
      'select count(*)::int n from public.prescription_items where prescription_id=$1',
      [prescriptionId],
    )).rows[0].n as number;
    expect(itemsAfterBlocked).toBe(0); // denial proof: nothing persisted

    // Confirmed override: justification only — the trigger stamps the actor
    // (auth.uid()), the clock, and the (then-empty) warning snapshot.
    await asClinician();
    await q.query(
      `update public.prescriptions
          set safety_override_reason='Documented alternative unavailable; dermatology advised'
        where id=$1`,
      [prescriptionId],
    );
    await su();
    let header = (await q.query(
      `select status, notes, safety_confirmed_by, safety_confirmed_at, safety_override_reason, safety_warnings
         from public.prescriptions where id=$1`,
      [prescriptionId],
    )).rows[0] as Record<string, unknown>;
    expect(header.status).toBe('pending');
    expect(header.notes).toBeNull();
    expect(String(header.safety_confirmed_by)).toBe(CLINICIAN);
    expect(header.safety_confirmed_at).not.toBeNull();
    expect(String(header.safety_override_reason)).toMatch(/dermatology advised/);
    expect(header.safety_warnings).toBe(''); // no lines existed at confirmation time

    // The line now writes (the header carries a server-validated confirmation)...
    await asClinician();
    await q.query(
      `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
       values($1,'Amoxicillin','500mg','TDS',5,10,250)`,
      [prescriptionId],
    );

    // ...but the confirmation snapshot is STALE (computed before the line
    // existed) — dispensing must be refused until a fresh re-stamp.
    let dispenseState = '00000';
    try {
      await q.query(`update public.prescriptions set status='dispensed' where id=$1`, [prescriptionId]);
    } catch (err) {
      dispenseState = sqlStateOf(err);
    }
    expect(dispenseState).toBe('P0001');

    // Re-stamp after the final set — exactly what saveVisitPrescription now
    // does after writing the medication lines.
    await q.query(
      `update public.prescriptions
          set safety_confirmed_by=null,
              safety_override_reason='Documented alternative unavailable; dermatology advised'
        where id=$1`,
      [prescriptionId],
    );
    await su();
    header = (await q.query(
      `select safety_confirmed_by, safety_warnings from public.prescriptions where id=$1`,
      [prescriptionId],
    )).rows[0] as Record<string, unknown>;
    expect(String(header.safety_confirmed_by)).toBe(CLINICIAN);
    expect(String(header.safety_warnings)).toMatch(/Allergy: Amoxicillin vs penicillin/);

    await asClinician();
    await q.query(`update public.prescriptions set status='dispensed' where id=$1`, [prescriptionId]);
    await su();
    const finalStatus = (await q.query(
      `select status from public.prescriptions where id=$1`,
      [prescriptionId],
    )).rows[0].status as string;
    expect(finalStatus).toBe('dispensed');
  });

  it('schema facts: the four server-owned safety columns exist on prescriptions (and none on prescription_items)', async () => {
    await su();
    const cols = (await q.query(
      `select column_name from information_schema.columns
        where table_schema='public' and table_name='prescriptions'
          and column_name in ('safety_confirmed_by','safety_confirmed_at','safety_override_reason','safety_warnings')
        order by column_name`,
    )).rows.map((r: { column_name: string }) => r.column_name);
    expect(cols).toEqual(['safety_confirmed_at', 'safety_confirmed_by', 'safety_override_reason', 'safety_warnings']);
    // The audit trail lives on the header only — items carry no safety columns.
    const itemCols = (await q.query(
      `select count(*)::int n from information_schema.columns
        where table_schema='public' and table_name='prescription_items'
          and (column_name ilike '%safety%' or column_name ilike '%allerg%'
               or column_name ilike '%override%' or column_name ilike '%acknowledg%')`,
    )).rows[0].n as number;
    expect(itemCols).toBe(0);
  });

  it('schema facts: the three safety triggers and the six guard functions exist (placeholder catalogue included)', async () => {
    await su();
    const triggers = (await q.query(
      `select tgname from pg_trigger
        where tgrelid in ('public.prescriptions'::regclass, 'public.prescription_items'::regclass)
          and not tgisinternal
          and tgname in ('trg_prescriptions_safety_confirmation',
                         'trg_prescriptions_safety_dispense',
                         'trg_prescription_items_safety_gate')`,
    )).rows.map((r: { tgname: string }) => r.tgname).sort();
    // Sorted in JS on both sides: DB collation of '_' vs 's' is not stable
    // across initialisation locales, the SET of names is what matters.
    expect(triggers).toEqual([
      'trg_prescriptions_safety_confirmation',
      'trg_prescriptions_safety_dispense',
      'trg_prescription_items_safety_gate',
    ].sort());
    const fns = (await q.query(
      `select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public'
          and proname in ('healthcare_prescription_safety_warnings',
                          'healthcare_allergy_class_groups',
                          'healthcare_drug_interaction_rules',
                          'trg_prescriptions_safety_confirmation_fn',
                          'trg_prescription_items_safety_gate_fn',
                          'trg_prescriptions_safety_dispense_fn')
        order by proname`,
    )).rows.map((r: { proname: string }) => r.proname);
    expect(fns).toHaveLength(6);
  });

  it('SERVER-SIDE: a confirmation without a >=3-char justification is refused (P0001)', async () => {
    const visitId = await newVisit();
    await asClinician();
    const prescriptionId = randomUUID();
    await q.query(
      `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
       values($1,$2,$3,$4,$5,'pending')`,
      [prescriptionId, business, visitId, PATIENT, CLINICIAN],
    );
    let state = '00000';
    try {
      await q.query(
        `update public.prescriptions set safety_override_reason='ab' where id=$1`,
        [prescriptionId],
      );
    } catch (err) {
      state = sqlStateOf(err);
    }
    expect(state).toBe('P0001');
  });

  it('SERVER-SIDE: confirmation is refused for a role outside the PLACEHOLDER clinician-side set (pharmacist passes RLS but is not clinician|medical_director)', async () => {
    const pharmacist = randomUUID();
    await su();
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [
      pharmacist, 'def10a-pharmacist@kwacha.mw', JSON.stringify({ full_name: 'DEF-10A Pharmacist' }),
    ]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [pharmacist, 'DEF-10A Pharmacist']);
    await q.query(
      "insert into public.business_users(business_id,user_id,role,clinical_role,is_active) values($1,$2,'viewer','pharmacist',true)",
      [business, pharmacist],
    );
    const visitId = await newVisit();
    const prescriptionId = randomUUID();
    await q.query(
      `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
       values($1,$2,$3,$4,$5,'pending')`,
      [prescriptionId, business, visitId, PATIENT, CLINICIAN],
    );
    // pharmacy_write RLS includes 'pharmacist', so the UPDATE reaches the
    // trigger — and the PLACEHOLDER role rule (pending the HEALTH-002
    // minimum-role decision) refuses it.
    await q.query(
      "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','authenticated',false)",
      [pharmacist],
    );
    let state = '00000';
    try {
      await q.query(
        `update public.prescriptions set safety_override_reason='Covering for the busy clinician' where id=$1`,
        [prescriptionId],
      );
    } catch (err) {
      state = sqlStateOf(err);
    }
    expect(state).toBe('P0001');
    await su();
    const header = (await q.query(
      'select safety_confirmed_by from public.prescriptions where id=$1',
      [prescriptionId],
    )).rows[0];
    expect(header.safety_confirmed_by).toBeNull(); // nothing was stamped
  });

  it('SERVER-SIDE: safe sets are never blocked; an interaction pair is blocked unconfirmed (warfarin + ibuprofen)', async () => {
    const visitId = await newVisit();
    await asClinician();
    // Clean: penicillin-allergic patient, paracetamol — no confirmation needed,
    // dispensing flows straight through.
    const cleanId = randomUUID();
    await q.query(
      `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
       values($1,$2,$3,$4,$5,'pending')`,
      [cleanId, business, visitId, PATIENT, CLINICIAN],
    );
    await q.query(
      `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
       values($1,'Paracetamol','500mg','QDS',5,20,50)`,
      [cleanId],
    );
    await q.query(`update public.prescriptions set status='dispensed' where id=$1`, [cleanId]);

    // Interaction: warfarin alone is safe; adding ibuprofen unconfirmed is refused.
    const pairId = randomUUID();
    await q.query(
      `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
       values($1,$2,$3,$4,$5,'pending')`,
      [pairId, business, visitId, PATIENT, CLINICIAN],
    );
    await q.query(
      `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
       values($1,'Warfarin','5mg','OD',7,7,100)`,
      [pairId],
    );
    let state = '00000';
    try {
      await q.query(
        `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
         values($1,'Ibuprofen','400mg','TDS',5,15,50)`,
        [pairId],
      );
    } catch (err) {
      state = sqlStateOf(err);
    }
    expect(state).toBe('P0001');
    await su();
    const pairItems = (await q.query(
      'select count(*)::int n from public.prescription_items where prescription_id=$1',
      [pairId],
    )).rows[0].n as number;
    expect(pairItems).toBe(1); // only the safe warfarin line persisted
    const cleanStatus = (await q.query(
      'select status from public.prescriptions where id=$1',
      [cleanId],
    )).rows[0].status as string;
    expect(cleanStatus).toBe('dispensed');
  });
});