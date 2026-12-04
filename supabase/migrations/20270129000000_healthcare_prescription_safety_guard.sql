-- ============================================================================
-- 20270129000000 — DEF-10a server-side prescription safety guard
-- Stage-1 item 3 (principal directive 2026-12-04): "Enforce the DEF-10a
-- allergy/interaction override server-side, with placeholder rules marked
-- 'pending clinical approval'."
--
-- WHAT WAS TRUE BEFORE (round-3 evidence, findings-health.md):
--   The allergy/interaction override guard (assertPrescriptionSafetyConfirmed,
--   src/services/healthcareService.ts:575) was CLIENT-SIDE ONLY. A clinician-
--   role claim bypassing the UI could write an allergy-conflicting prescription
--   with a raw SQL INSERT (SQLSTATE 00000, no audit trail); no safety column
--   and no safety trigger existed on prescriptions/prescription_items.
--   Executable proof: tests/release/healthcare-def10a-override.test.ts.
--
-- WHAT THIS MIGRATION ADDS:
--   1. Four server-owned audit columns on public.prescriptions:
--        safety_confirmed_by       uuid           — the authenticated actor
--                                                   (server-stamped, never trusted
--                                                   from the client payload)
--        safety_confirmed_at       timestamptz    — server clock at confirmation
--        safety_override_reason    text           — clinician justification (>= 3 chars)
--        safety_warnings           text           — server-computed snapshot of the
--                                                   warnings covered at confirmation
--   2. A placeholder RULE CATALOGUE in SQL, mirroring the client catalogue in
--      src/services/healthcareService.ts (ALLERGY_CLASSES: 9 cross-reactivity
--      groups; DRUG_INTERACTION_RULES: 7 pairs):
--        healthcare_allergy_class_groups()   PENDING CLINICAL APPROVAL
--        healthcare_drug_interaction_rules() PENDING CLINICAL APPROVAL
--        healthcare_prescription_safety_warnings(patient, meds) -> text[]
--      !! The rule catalogue is a PLACEHOLDER. It reproduces the existing
--      client-side lists so the server enforces exactly what the UI enforces
--      today; it is NOT a clinically validated catalogue and must not be
--      treated as medical advice. Replace on clinical sign-off (DEF-10a /
--      HEALTH-002 remain decision items). !!
--   3. Three guarded triggers (all SECURITY INVOKER except the confirmation
--      stamper, which is SECURITY DEFINER solely so the placeholder role check
--      can read business_users; search_path pinned on every function):
--        trg_prescriptions_safety_confirmation — validates every confirmation
--          stamp: authenticated actor required (server-stamped), justification
--          >= 3 chars, PLACEHOLDER role rule (active clinician-side clinical
--          role 'clinician' | 'medical_director'; HEALTH-002's "minimum role"
--          decision is still OPEN — this is the placeholder), and recomputes
--          the warning snapshot server-side.
--        trg_prescription_items_safety_gate — a medication line whose resulting
--          set trips a warning may only be written when the header already
--          carries a server-validated confirmation; EDITING a medication NAME
--          into an unsafe set is always refused (remove the line and re-insert
--          after a fresh confirmation). This is the trigger that blocks the
--          round-3 raw-SQL bypass.
--        trg_prescriptions_safety_dispense — moving a prescription to
--          'dispensed'/'partially_dispensed' with unresolved warnings requires
--          a confirmation whose snapshot still matches the CURRENT medication
--          set (stale confirmations are refused; re-confirm after the final
--          set is saved). 'cancelled' is never blocked.
--   Trusted server contexts (service_role key, or a direct superuser session
--   with no JWT claims — migrations, backup/restore drills) bypass the guards;
--   documented, and consistent with service_role already being above RLS.
--
--   Client flow (saveVisitPrescription) is unchanged in behaviour for the UI:
--   it stamps the justification on the header, writes the lines, then re-stamps
--   once more after the final set so the dispense-time snapshot is fresh.
--
--   Idempotent: ADD COLUMN IF NOT EXISTS; CREATE OR REPLACE FUNCTION;
--   DROP TRIGGER IF EXISTS + CREATE; aborting post-checks. Rollback is
--   documented at the bottom (drops the three triggers and the four columns —
--   destructive of the audit trail, principal decision required).
-- ============================================================================

-- ── 1. Server-owned audit columns ────────────────────────────────────────────
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS safety_confirmed_by uuid;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS safety_confirmed_at timestamptz;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS safety_override_reason text;
ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS safety_warnings text;

-- ── 2. PLACEHOLDER rule catalogue (PENDING CLINICAL APPROVAL) ────────────────
-- Mirror of src/services/healthcareService.ts ALLERGY_CLASSES (as of 2027-01-29).
CREATE OR REPLACE FUNCTION public.healthcare_allergy_class_groups()
RETURNS SETOF text[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_catalog
AS $fn$
  -- PLACEHOLDER CATALOGUE — PENDING CLINICAL APPROVAL (DEF-10a / HEALTH-002).
  SELECT * FROM (VALUES
    (ARRAY['penicillin','penicillins','amoxicillin','ampicillin','augmentin','co-amoxiclav','cloxacillin','flucloxacillin','piperacillin']::text[]),
    (ARRAY['sulfa','sulfonamide','sulfonamides','cotrimoxazole','co-trimoxazole','sulfamethoxazole','sulfasalazine']::text[]),
    (ARRAY['cephalosporin','cephalosporins','cephalexin','ceftriaxone','cefuroxime','cefixime','cefaclor']::text[]),
    (ARRAY['nsaid','nsaids','ibuprofen','diclofenac','naproxen','meloxicam','piroxicam','indomethacin']::text[]),
    (ARRAY['aspirin','acetylsalicylic acid']::text[]),
    (ARRAY['opioid','opioids','codeine','morphine','tramadol','pethidine']::text[]),
    (ARRAY['tetracycline','tetracyclines','doxycycline']::text[]),
    (ARRAY['macrolide','macrolides','erythromycin','azithromycin','clarithromycin']::text[]),
    (ARRAY['latex']::text[])
  ) AS g(members)
$fn$;

-- Mirror of src/services/healthcareService.ts DRUG_INTERACTION_RULES (as of 2027-01-29).
CREATE OR REPLACE FUNCTION public.healthcare_drug_interaction_rules()
RETURNS TABLE(a text[], b text[], severity text, message text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_catalog
AS $fn$
  -- PLACEHOLDER CATALOGUE — PENDING CLINICAL APPROVAL (DEF-10a / HEALTH-002).
  SELECT * FROM (VALUES
    (ARRAY['warfarin']::text[],
     ARRAY['ibuprofen','diclofenac','naproxen','aspirin','ketorolac','celecoxib']::text[],
     'major',
     'Increased gastrointestinal and systemic bleeding risk when NSAIDs are combined with warfarin.'),
    (ARRAY['metformin']::text[],
     ARRAY['ciprofloxacin','levofloxacin']::text[],
     'moderate',
     'Fluoroquinolones can disturb glycaemic control alongside metformin; monitor blood glucose.'),
    (ARRAY['enalapril','lisinopril','ramipril','captopril','losartan','valsartan']::text[],
     ARRAY['spironolactone','potassium','ibuprofen','diclofenac','naproxen']::text[],
     'major',
     'Risk of hyperkalaemia or acute renal impairment when combining RAAS blockade with potassium-sparing agents or NSAIDs.'),
    (ARRAY['clarithromycin','erythromycin','azithromycin']::text[],
     ARRAY['simvastatin','atorvastatin','amiodarone']::text[],
     'major',
     'CYP3A4 / QT prolongation risk; monitor ECG or consider an alternative antibiotic/statin.'),
    (ARRAY['glibenclamide','glimepiride','gliclazide']::text[],
     ARRAY['fluconazole','cotrimoxazole','sulfamethoxazole','ciprofloxacin']::text[],
     'major',
     'Potentiated hypoglycaemia risk with sulfonylureas; check capillary glucose closely.'),
    (ARRAY['atenolol','propranolol','bisoprolol','metoprolol']::text[],
     ARRAY['verapamil','diltiazem']::text[],
     'major',
     'Additive bradycardia and AV conduction block risk.'),
    (ARRAY['artemether','lumefantrine','coartem']::text[],
     ARRAY['ciprofloxacin','halofantrine','ondansetron','fluconazole']::text[],
     'moderate',
     'Potential QT interval prolongation; monitor clinically.')
  ) AS r(a, b, severity, message)
$fn$;

-- Warning engine — faithful mirror of findAllergyWarnings + findDrugInteractions:
--   allergens: trim/lower/whitespace-collapsed, kept when length >= 3;
--   medications: trimmed, kept when non-empty; direct match = substring either
--   direction; class match = a cross-reactivity group contains BOTH the allergen
--   and the medication (member equals / is substring of either side);
--   interactions: trimmed names of length >= 2, distinct lower-cased pairs,
--   rule keyword = substring either direction, deduplicated per (pair, severity).
-- SECURITY INVOKER: patients/prescriptions are read under the CALLER's RLS, so
-- the function cannot be used as an allergy oracle by roles that cannot see the
-- patient. Returns warnings sorted, joined with '; ' by callers (the snapshot
-- format compared/stored in safety_warnings).
CREATE OR REPLACE FUNCTION public.healthcare_prescription_safety_warnings(
  p_patient_id uuid,
  p_medication_names text[]
)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_warnings text[];
BEGIN
  WITH allergens AS (
    SELECT DISTINCT lower(regexp_replace(btrim(a.allergen), '[[:space:]]+', ' ', 'g')) AS allergen
    FROM public.patients p
    CROSS JOIN LATERAL unnest(COALESCE(p.allergies, '{}'::text[])) AS a(allergen)
    WHERE p.id = p_patient_id
      AND length(btrim(a.allergen)) >= 3
  ),
  meds AS (
    SELECT btrim(m) AS name,
           lower(regexp_replace(btrim(m), '[[:space:]]+', ' ', 'g')) AS norm
    FROM unnest(COALESCE(p_medication_names, '{}'::text[])) AS m
    WHERE length(btrim(m)) > 0
  ),
  allergy_hits AS (
    -- Mirrors findAllergyWarnings: direct substring either direction, or a
    -- shared cross-reactivity group (member equals / is a substring of either
    -- side, on the normalised allergen and the normalised medication).
    SELECT DISTINCT 'Allergy: ' || meds.name || ' vs ' || al.allergen AS w
    FROM meds
    JOIN allergens al
      ON strpos(meds.norm, al.allergen) > 0
      OR strpos(al.allergen, meds.norm) > 0
      OR EXISTS (
        SELECT 1
        FROM public.healthcare_allergy_class_groups() AS g(members)
        WHERE EXISTS (
                SELECT 1 FROM unnest(g.members) mem
                WHERE al.allergen = mem
                   OR strpos(al.allergen, mem) > 0
                   OR strpos(mem, al.allergen) > 0)
          AND EXISTS (
                SELECT 1 FROM unnest(g.members) mem
                WHERE meds.norm = mem
                   OR strpos(meds.norm, mem) > 0
                   OR strpos(mem, meds.norm) > 0)
      )
  ),
  pairs AS (
    -- Mirrors findDrugInteractions: distinct lower-cased names of length >= 2,
    -- ordered pairs (the client compares i < j on its cleaned list).
    SELECT x.name AS name_a, y.name AS name_b, x.norm AS norm_a, y.norm AS norm_b
    FROM meds x
    JOIN meds y
      ON x.norm < y.norm
     AND length(x.norm) >= 2
     AND length(y.norm) >= 2
  ),
  interaction_hits AS (
    SELECT DISTINCT 'Interaction: ' || p.name_a || ' + ' || p.name_b || ' [' || r.severity || ']' AS w
    FROM pairs p
    JOIN public.healthcare_drug_interaction_rules() r
      ON (EXISTS (SELECT 1 FROM unnest(r.a) kw WHERE strpos(p.norm_a, kw) > 0)
          AND EXISTS (SELECT 1 FROM unnest(r.b) kw WHERE strpos(p.norm_b, kw) > 0))
      OR (EXISTS (SELECT 1 FROM unnest(r.a) kw WHERE strpos(p.norm_b, kw) > 0)
          AND EXISTS (SELECT 1 FROM unnest(r.b) kw WHERE strpos(p.norm_a, kw) > 0))
  )
  SELECT COALESCE(array_agg(w ORDER BY w), '{}'::text[])
  INTO v_warnings
  FROM (
    SELECT w FROM allergy_hits
    UNION ALL
    SELECT w FROM interaction_hits
  ) combined(w);

  RETURN v_warnings;
END
$fn$;

-- ── 3a. Confirmation stamper/validator (trg_prescriptions_safety_confirmation) ─
-- SECURITY DEFINER solely so the PLACEHOLDER role check can read business_users
-- under the owner's rights; it exposes no row data (boolean check + snapshot of
-- warnings the caller's own UI already displayed). search_path pinned.
CREATE OR REPLACE FUNCTION public.trg_prescriptions_safety_confirmation_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_role text := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_uid uuid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
  v_reason text := btrim(COALESCE(NEW.safety_override_reason, ''));
BEGIN
  -- The trigger WHEN guarantees at least one confirmation value on NEW; a full
  -- clear (all four columns NULL) never reaches this body and needs no
  -- normalisation (see the trigger comment).

  -- Trusted server contexts: service_role key, or direct superuser session with
  -- no JWT claims (migrations, backup/restore). Documented bypass.
  IF v_role = 'service_role' OR (v_role = '' AND v_uid IS NULL) THEN
    NEW.safety_confirmed_at := COALESCE(NEW.safety_confirmed_at, now());
    RETURN NEW;
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'DEF-10a guard: an authenticated clinician is required to confirm a prescription safety override'
      USING ERRCODE = 'P0001';
  END IF;

  -- The confirmation must name the authenticated actor when one is explicitly
  -- supplied; a NULL actor in the payload means "server, stamp me" (the client
  -- supplies the justification, never the identity).
  IF NEW.safety_confirmed_by IS NOT NULL AND NEW.safety_confirmed_by <> v_uid THEN
    RAISE EXCEPTION 'DEF-10a guard: safety override confirmation must name the authenticated actor (auth.uid() = %), got %', v_uid, NEW.safety_confirmed_by
      USING ERRCODE = 'P0001';
  END IF;
  NEW.safety_confirmed_by := v_uid;

  IF length(v_reason) < 3 THEN
    RAISE EXCEPTION 'DEF-10a guard: a clinical override justification of at least 3 characters is required when confirming an allergy or drug-interaction override'
      USING ERRCODE = 'P0001';
  END IF;
  NEW.safety_override_reason := v_reason;
  NEW.safety_confirmed_at := now();

  -- PLACEHOLDER role rule — HEALTH-002's "minimum role allowed to override"
  -- decision is still OPEN; until the principal answers it, an ACTIVE membership
  -- with a clinician-side clinical role ('clinician' | 'medical_director') is
  -- required. PENDING CLINICAL APPROVAL.
  IF NOT EXISTS (
    SELECT 1
    FROM public.business_users bu
    WHERE bu.business_id = NEW.business_id
      AND bu.user_id = v_uid
      AND bu.is_active
      AND bu.clinical_role IN ('clinician', 'medical_director')
  ) THEN
    RAISE EXCEPTION 'DEF-10a guard: override confirmation requires an active clinician-side clinical role (clinician | medical_director) on the business [PLACEHOLDER rule — pending the HEALTH-002 minimum-role decision and clinical approval of the rule catalogue]'
      USING ERRCODE = 'P0001';
  END IF;

  -- Server-computed audit snapshot of the warnings covered at this moment.
  SELECT COALESCE(array_to_string(
           public.healthcare_prescription_safety_warnings(
             NEW.patient_id,
             COALESCE((SELECT array_agg(i.medication_name)
                       FROM public.prescription_items i
                       WHERE i.prescription_id = NEW.id), '{}'::text[])),
           '; '), '')
    INTO NEW.safety_warnings;

  RETURN NEW;
END
$fn$;

-- ── 3b. Medication-line gate (trg_prescription_items_safety_gate) ────────────
CREATE OR REPLACE FUNCTION public.trg_prescription_items_safety_gate_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_role text := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_uid uuid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
  v_names text[];
  v_patient uuid;
  v_warnings text[];
BEGIN
  -- Trusted server contexts (service_role key / direct superuser session).
  IF v_role = 'service_role' OR (v_role = '' AND v_uid IS NULL) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- The medication set that would exist after this write.
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(medication_name) INTO v_names
    FROM public.prescription_items
    WHERE prescription_id = NEW.prescription_id AND id <> OLD.id;
  ELSE
    SELECT array_agg(medication_name) INTO v_names
    FROM public.prescription_items
    WHERE prescription_id = NEW.prescription_id;
  END IF;
  v_names := COALESCE(v_names, '{}'::text[]) || ARRAY[NEW.medication_name];

  SELECT patient_id INTO v_patient
  FROM public.prescriptions
  WHERE id = NEW.prescription_id;
  IF v_patient IS NULL THEN
    RETURN NEW; -- not visible to this role; RLS/FK own that error
  END IF;

  v_warnings := public.healthcare_prescription_safety_warnings(v_patient, v_names);
  IF COALESCE(cardinality(v_warnings), 0) = 0 THEN
    RETURN NEW; -- safe set: never blocked
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.prescriptions p
    WHERE p.id = NEW.prescription_id
      AND p.safety_confirmed_by IS NOT NULL
      AND p.safety_confirmed_at IS NOT NULL
      AND length(btrim(COALESCE(p.safety_override_reason, ''))) >= 3
  ) THEN
    -- Editing a medication NAME into an unsafe set always demands the
    -- remove-and-re-insert path after a fresh confirmation (the re-save flow
    -- deletes + re-inserts lines, so it is unaffected).
    IF TG_OP = 'UPDATE' AND NEW.medication_name IS DISTINCT FROM OLD.medication_name THEN
      RAISE EXCEPTION 'DEF-10a guard: editing a medication line into an unresolved-warning set (% ...) is refused — remove the line and re-insert it after a fresh override confirmation on the prescription header',
        array_to_string(v_warnings, '; ')
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  -- The round-3 raw-SQL bypass, now blocked.
  RAISE EXCEPTION 'DEF-10a guard: refusing to write prescription medication line(s) with unresolved allergy/interaction warnings (% ...). Confirm the clinician override on the prescription header first (server-stamped actor + justification of at least 3 characters). [server-side enforcement of DEF-10a; rule catalogue is a PENDING-CLINICAL-APPROVAL placeholder mirroring healthcareService.ts]',
    array_to_string(v_warnings, '; ')
    USING ERRCODE = 'P0001';
END
$fn$;

-- ── 3c. Dispense gate (trg_prescriptions_safety_dispense) ────────────────────
CREATE OR REPLACE FUNCTION public.trg_prescriptions_safety_dispense_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
  v_role text := COALESCE(current_setting('request.jwt.claim.role', true), '');
  v_uid uuid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
  v_warnings text[];
  v_snapshot text;
BEGIN
  IF v_role = 'service_role' OR (v_role = '' AND v_uid IS NULL) THEN
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('dispensed', 'partially_dispensed') THEN
    v_warnings := public.healthcare_prescription_safety_warnings(
      NEW.patient_id,
      COALESCE((SELECT array_agg(i.medication_name)
                FROM public.prescription_items i
                WHERE i.prescription_id = NEW.id), '{}'::text[]));
    IF COALESCE(cardinality(v_warnings), 0) > 0 THEN
      v_snapshot := array_to_string(v_warnings, '; ');
      IF NEW.safety_confirmed_by IS NULL
         OR NEW.safety_confirmed_at IS NULL
         OR length(btrim(COALESCE(NEW.safety_override_reason, ''))) < 3
         OR COALESCE(NEW.safety_warnings, '') <> v_snapshot THEN
        RAISE EXCEPTION 'DEF-10a guard: refusing to move a prescription with unresolved allergy/interaction warnings (% ...) to status %: the override confirmation on the header is missing or STALE (its warning snapshot no longer matches the current medication set). Re-confirm the override after the final medication set is saved. [PLACEHOLDER rule set — pending clinical approval]',
          array_to_string(v_warnings, '; '), NEW.status
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$fn$;

-- ── 4. Triggers (idempotent) ─────────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_prescriptions_safety_confirmation ON public.prescriptions;
-- NB: the WHEN clause may not reference TG_OP, and for a trigger covering
-- INSERT it may not reference OLD at all (statically rejected). NEW-based
-- disjuncts suffice: the UPDATE OF column list restricts updates to those that
-- touch the safety columns, and clearing (all four set to NULL) needs no
-- trigger — clients clear explicitly, and any stale safety_confirmed_at /
-- safety_warnings left behind are inert because both the item gate and the
-- dispense gate require safety_confirmed_by + a >=3-char justification.
CREATE TRIGGER trg_prescriptions_safety_confirmation
  BEFORE INSERT OR UPDATE OF safety_confirmed_by, safety_confirmed_at, safety_override_reason, safety_warnings
  ON public.prescriptions
  FOR EACH ROW
  WHEN (NEW.safety_confirmed_by IS NOT NULL OR NEW.safety_override_reason IS NOT NULL)
  EXECUTE FUNCTION public.trg_prescriptions_safety_confirmation_fn();

DROP TRIGGER IF EXISTS trg_prescription_items_safety_gate ON public.prescription_items;
CREATE TRIGGER trg_prescription_items_safety_gate
  BEFORE INSERT OR UPDATE
  ON public.prescription_items
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_prescription_items_safety_gate_fn();

DROP TRIGGER IF EXISTS trg_prescriptions_safety_dispense ON public.prescriptions;
CREATE TRIGGER trg_prescriptions_safety_dispense
  BEFORE UPDATE OF status
  ON public.prescriptions
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status
        AND NEW.status IN ('dispensed', 'partially_dispensed'))
  EXECUTE FUNCTION public.trg_prescriptions_safety_dispense_fn();

-- ── 5. Post-apply check (aborts the whole migration on mismatch) ─────────────
DO $$
DECLARE
  v_missing_cols text;
  v_trg_count int;
  v_fn_count int;
BEGIN
  SELECT string_agg(c, ', ') INTO v_missing_cols
  FROM unnest(ARRAY['safety_confirmed_by','safety_confirmed_at','safety_override_reason','safety_warnings']) AS c
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns ic
    WHERE ic.table_schema = 'public' AND ic.table_name = 'prescriptions' AND ic.column_name = c);
  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'safety-guard post-check FAILED: missing column(s): %', v_missing_cols;
  END IF;

  SELECT count(*) INTO v_trg_count
  FROM pg_trigger
  WHERE NOT tgisinternal
    AND ((tgrelid = 'public.prescriptions'::regclass AND tgname IN ('trg_prescriptions_safety_confirmation','trg_prescriptions_safety_dispense'))
      OR (tgrelid = 'public.prescription_items'::regclass AND tgname = 'trg_prescription_items_safety_gate'));
  IF v_trg_count <> 3 THEN
    RAISE EXCEPTION 'safety-guard post-check FAILED: expected 3 safety triggers, found %', v_trg_count;
  END IF;

  SELECT count(*) INTO v_fn_count
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('healthcare_prescription_safety_warnings',
                      'healthcare_allergy_class_groups',
                      'healthcare_drug_interaction_rules',
                      'trg_prescriptions_safety_confirmation_fn',
                      'trg_prescription_items_safety_gate_fn',
                      'trg_prescriptions_safety_dispense_fn');
  IF v_fn_count <> 6 THEN
    RAISE EXCEPTION 'safety-guard post-check FAILED: expected 6 safety functions, found %', v_fn_count;
  END IF;

  RAISE NOTICE 'healthcare prescription safety guard post-check PASSED (4 columns, 3 triggers, 6 functions)';
END
$$;

-- ── ROLLBACK (commented — manual only; destructive of the audit trail) ───────
-- DROP TRIGGER IF EXISTS trg_prescriptions_safety_dispense ON public.prescriptions;
-- DROP TRIGGER IF EXISTS trg_prescription_items_safety_gate ON public.prescription_items;
-- DROP TRIGGER IF EXISTS trg_prescriptions_safety_confirmation ON public.prescriptions;
-- ALTER TABLE public.prescriptions DROP COLUMN IF EXISTS safety_warnings;
-- ALTER TABLE public.prescriptions DROP COLUMN IF EXISTS safety_override_reason;
-- ALTER TABLE public.prescriptions DROP COLUMN IF EXISTS safety_confirmed_at;
-- ALTER TABLE public.prescriptions DROP COLUMN IF EXISTS safety_confirmed_by;
-- DROP FUNCTION IF EXISTS public.trg_prescriptions_safety_dispense_fn();
-- DROP FUNCTION IF EXISTS public.trg_prescription_items_safety_gate_fn();
-- DROP FUNCTION IF EXISTS public.trg_prescriptions_safety_confirmation_fn();
-- DROP FUNCTION IF EXISTS public.healthcare_prescription_safety_warnings(uuid, text[]);
-- DROP FUNCTION IF EXISTS public.healthcare_drug_interaction_rules();
-- DROP FUNCTION IF EXISTS public.healthcare_allergy_class_groups();
-- Principal decision required before any rollback: rows confirmed under this
-- guard lose their audit trail, and the client guard (which still stamps
-- notes) would return to being the only enforcement.
