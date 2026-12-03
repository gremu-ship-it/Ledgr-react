-- WP-08b (DEF-10b): Clinical Consultation Signed-Note Lock & Immutable Addendum Workflow
-- Adds draft/signed lock columns to public.clinical_consultations, enforces a
-- BEFORE UPDATE/DELETE immutability trigger on signed notes, creates the
-- append-only public.clinical_consultation_addenda table with branch-scoped
-- FORCE ROW LEVEL SECURITY and PHI-redacted clinical audit triggers.

-- ── 1. Signed-note lock columns on clinical_consultations ───────────────────
ALTER TABLE public.clinical_consultations
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS signed_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'clinical_consultations_status_check'
       AND conrelid = 'public.clinical_consultations'::regclass
  ) THEN
    ALTER TABLE public.clinical_consultations
      ADD CONSTRAINT clinical_consultations_status_check
      CHECK (status IN ('draft', 'signed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_clinical_consultations_status
  ON public.clinical_consultations (business_id, status);

-- ── 2. Append-only clinical_consultation_addenda table ──────────────────────
CREATE TABLE IF NOT EXISTS public.clinical_consultation_addenda (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  consultation_id uuid NOT NULL REFERENCES public.clinical_consultations(id) ON DELETE CASCADE,
  visit_id uuid NOT NULL REFERENCES public.patient_visits(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  author_id uuid NOT NULL,
  reason text,
  addendum_text text NOT NULL CHECK (length(btrim(addendum_text)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_clinical_consultation_addenda_consultation
  ON public.clinical_consultation_addenda (business_id, consultation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_clinical_consultation_addenda_branch
  ON public.clinical_consultation_addenda (business_id, branch_id);

ALTER TABLE public.clinical_consultation_addenda ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_consultation_addenda FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.clinical_consultation_addenda FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.clinical_consultation_addenda TO authenticated;

DROP POLICY IF EXISTS "clinical_consultation_addenda_select" ON public.clinical_consultation_addenda;
DROP POLICY IF EXISTS "clinical_consultation_addenda_insert" ON public.clinical_consultation_addenda;

CREATE POLICY "clinical_consultation_addenda_select"
  ON public.clinical_consultation_addenda
  FOR SELECT
  TO authenticated
  USING (
    public.can_read_clinical_notes(business_id)
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

CREATE POLICY "clinical_consultation_addenda_insert"
  ON public.clinical_consultation_addenda
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_write_clinical_notes(business_id)
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

-- ── 3. BEFORE INSERT/UPDATE/DELETE immutability trigger on consultations ─────
CREATE OR REPLACE FUNCTION public.enforce_clinical_consultation_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'signed' OR OLD.signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Signed clinical consultation (%) is locked and immutable and cannot be deleted', OLD.id
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'signed' OR OLD.signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Signed clinical consultation (%) is locked and immutable; append a clinical addendum instead', OLD.id
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status = 'signed' THEN
      IF auth.uid() IS NOT NULL
         AND NOT public.can_write_clinical_notes(NEW.business_id) THEN
        RAISE EXCEPTION 'Insufficient clinical permission to sign consultation (%)' , OLD.id
          USING ERRCODE = '42501';
      END IF;
      NEW.signed_at := COALESCE(NEW.signed_at, now());
      NEW.signed_by := COALESCE(NEW.signed_by, auth.uid(), NEW.doctor_id);
    ELSE
      NEW.status := 'draft';
      NEW.signed_at := NULL;
      NEW.signed_by := NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'INSERT'
  IF NEW.status = 'signed' THEN
    IF auth.uid() IS NOT NULL
       AND NOT public.can_write_clinical_notes(NEW.business_id) THEN
      RAISE EXCEPTION 'Insufficient clinical permission to create signed consultation'
        USING ERRCODE = '42501';
    END IF;
    NEW.signed_at := COALESCE(NEW.signed_at, now());
    NEW.signed_by := COALESCE(NEW.signed_by, auth.uid(), NEW.doctor_id);
  ELSE
    NEW.status := 'draft';
    NEW.signed_at := NULL;
    NEW.signed_by := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_clinical_consultation_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_clinical_consultation_immutability ON public.clinical_consultations;
CREATE TRIGGER trg_enforce_clinical_consultation_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.clinical_consultations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_consultation_immutability();

-- ── 4. Append-only validation trigger on clinical_consultation_addenda ───────
CREATE OR REPLACE FUNCTION public.enforce_clinical_consultation_addendum_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_consult record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Clinical consultation addenda are append-only and immutable'
      USING ERRCODE = '42501';
  END IF;

  SELECT id, business_id, branch_id, visit_id, patient_id, status, signed_at
    INTO v_consult
    FROM public.clinical_consultations
   WHERE id = NEW.consultation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced clinical consultation (%) does not exist', NEW.consultation_id
      USING ERRCODE = '23503';
  END IF;

  IF v_consult.status <> 'signed' OR v_consult.signed_at IS NULL THEN
    RAISE EXCEPTION 'Addenda can only be attached to a signed clinical consultation (%)' , NEW.consultation_id
      USING ERRCODE = '42501';
  END IF;

  IF v_consult.business_id <> NEW.business_id
     OR v_consult.visit_id <> NEW.visit_id
     OR v_consult.patient_id <> NEW.patient_id THEN
    RAISE EXCEPTION 'Addendum business/visit/patient mismatch with signed consultation (%)' , NEW.consultation_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.branch_id IS NULL THEN
    NEW.branch_id := v_consult.branch_id;
  ELSIF v_consult.branch_id IS NOT NULL AND NEW.branch_id <> v_consult.branch_id THEN
    RAISE EXCEPTION 'Addendum branch_id does not match consultation branch_id'
      USING ERRCODE = '42501';
  END IF;

  NEW.addendum_text := btrim(NEW.addendum_text);
  NEW.reason := NULLIF(btrim(COALESCE(NEW.reason, '')), '');
  NEW.author_id := COALESCE(auth.uid(), NEW.author_id);

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_clinical_consultation_addendum_rules() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_clinical_consultation_addendum_rules ON public.clinical_consultation_addenda;
CREATE TRIGGER trg_enforce_clinical_consultation_addendum_rules
  BEFORE INSERT OR UPDATE OR DELETE ON public.clinical_consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION public.enforce_clinical_consultation_addendum_rules();

-- ── 5. Sign RPC helper (SECURITY INVOKER — honours RLS & immutability trigger) ─
CREATE OR REPLACE FUNCTION public.sign_clinical_consultation(p_consultation_id uuid)
RETURNS public.clinical_consultations
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  v_row public.clinical_consultations;
BEGIN
  UPDATE public.clinical_consultations
     SET status = 'signed',
         signed_at = COALESCE(signed_at, now()),
         signed_by = COALESCE(auth.uid(), doctor_id),
         updated_at = now()
   WHERE id = p_consultation_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Clinical consultation (%) not found or access denied', p_consultation_id
      USING ERRCODE = '42501';
  END IF;

  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.sign_clinical_consultation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sign_clinical_consultation(uuid) TO authenticated;

-- ── 6. Extend PHI redaction + attach audit trigger to addenda ────────────────
CREATE OR REPLACE FUNCTION public._redact_healthcare_audit_phi(p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $function$
DECLARE
  v_key text;
  v_out jsonb;
BEGIN
  IF p_data IS NULL THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_data) <> 'object' THEN
    RETURN p_data;
  END IF;

  v_out := public._redact_audit_pii(p_data);
  FOREACH v_key IN ARRAY ARRAY[
    'first_name', 'last_name', 'phone', 'email', 'address',
    'emergency_contact_name', 'emergency_contact_phone',
    'allergies', 'chronic_conditions',
    'chief_complaint', 'history_of_present_illness', 'physical_examination',
    'diagnosis', 'treatment_plan', 'doctor_notes',
    'triage_notes', 'telemedicine_notes', 'instructions', 'notes',
    'result_value', 'technician_notes', 'findings', 'impression',
    'note', 'admission_reason', 'discharge_summary', 'reason',
    'addendum_text'
  ]
  LOOP
    IF v_out ? v_key THEN
      v_out := v_out || jsonb_build_object(v_key, '[REDACTED]');
    END IF;
  END LOOP;

  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public._redact_healthcare_audit_phi(jsonb) FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_clinical_consultation_addenda ON public.clinical_consultation_addenda;
CREATE TRIGGER trg_audit_clinical_consultation_addenda
  AFTER INSERT OR UPDATE OR DELETE ON public.clinical_consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();
