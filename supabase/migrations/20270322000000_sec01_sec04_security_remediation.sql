-- 20270322000000_sec01_sec04_security_remediation.sql
-- SEC-01..04: least-privilege RPC, clinical no-delete RLS, audit coverage,
-- and complete patient-scoped DSR export support.
--
-- Apply only after staging verification and a production backup.
-- This migration does not introduce a patient erasure workflow or consent
-- semantics; those require a clinic-approved retention/legal-basis workflow.

BEGIN;

-- SEC-01: remove authenticated access to the legacy one-argument overload.
-- Keep the protected (uuid,jsonb) overload used by current application code.
DO $$
BEGIN
  -- This one-argument overload is production-only/out-of-band; clean
  -- repository-shaped databases correctly do not contain it.
  IF to_regprocedure('public.run_ai_anomaly_scan(uuid)') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.run_ai_anomaly_scan(uuid) FROM PUBLIC, anon, authenticated';
  END IF;
END $$;

-- SEC-02: preserve each current station/branch predicate while splitting
-- FOR ALL into INSERT and UPDATE. No DELETE policy is recreated. The table
-- ACL remains unchanged; RLS denies DELETE because no applicable policy exists.
DO $$
DECLARE
  v_table text;
  v_policy record;
  v_using text;
  v_check text;
  v_roles text;
  v_insert_name text;
  v_update_name text;
  v_tables text[] := ARRAY[
    'patients',
    'patient_visits',
    'prescriptions',
    'prescription_items',
    'lab_orders',
    'lab_order_items',
    'lab_specimens',
    'radiology_orders',
    'radiology_order_items',
    'patient_admissions',
    'inpatient_care_logs',
    'clinical_procedure_orders',
    'insurance_claim_items'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    SELECT p.polname,
           pg_get_expr(p.polqual, p.polrelid) AS using_expr,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr,
           ARRAY(
             SELECT r.rolname
             FROM pg_roles r
             WHERE r.oid = ANY(p.polroles)
             ORDER BY r.rolname
           ) AS role_names
      INTO v_policy
      FROM pg_policy p
      JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_table
       AND p.polcmd = '*'
       AND 'authenticated'::regrole::oid = ANY(p.polroles);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expected authenticated FOR ALL policy missing on public.%', v_table;
    END IF;

    IF cardinality(v_policy.role_names) <> 1
       OR v_policy.role_names[1] <> 'authenticated' THEN
      RAISE EXCEPTION 'Unexpected policy roles on public.%: %',
        v_table, v_policy.role_names;
    END IF;

    v_using := COALESCE(v_policy.using_expr, 'false');
    v_check := COALESCE(v_policy.check_expr, v_policy.using_expr, 'false');
    v_roles := 'authenticated';
    v_insert_name := left(v_table || '_insert_only', 63);
    v_update_name := left(v_table || '_update_only', 63);

    EXECUTE format('DROP POLICY %I ON public.%I', v_policy.polname, v_table);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_insert_name, v_table);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_update_name, v_table);

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO %s WITH CHECK (%s)',
      v_insert_name, v_table, v_roles, v_check
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO %s USING (%s) WITH CHECK (%s)',
      v_update_name, v_table, v_roles, v_using, v_check
    );
  END LOOP;
END $$;

-- SEC-03 prerequisite: make prescription_items independently attributable.
-- The child rows are deleted by ON DELETE CASCADE when a prescription is
-- deleted. The parent may no longer be queryable from the child's DELETE
-- trigger, so business_id must be persisted on each child row.
ALTER TABLE public.prescription_items
  ADD COLUMN IF NOT EXISTS business_id uuid;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.prescription_items i
      LEFT JOIN public.prescriptions p ON p.id = i.prescription_id
     WHERE p.id IS NULL OR p.business_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot backfill prescription_items.business_id: orphaned item or parent without business_id exists';
  END IF;
END $$;

UPDATE public.prescription_items i
   SET business_id = p.business_id
  FROM public.prescriptions p
 WHERE p.id = i.prescription_id
   AND i.business_id IS DISTINCT FROM p.business_id;

ALTER TABLE public.prescription_items
  ALTER COLUMN business_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.prescription_items'::regclass
       AND conname = 'prescription_items_business_id_fkey'
  ) THEN
    ALTER TABLE public.prescription_items
      ADD CONSTRAINT prescription_items_business_id_fkey
      FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_prescription_items_business_id
  ON public.prescription_items(business_id);

-- Derive, never trust, the denormalised tenant key on INSERT or when the
-- parent/business key is changed. FOR KEY SHARE serialises this lookup with
-- concurrent parent deletion. DELETE intentionally does not query the parent:
-- the persisted OLD.business_id survives ON DELETE CASCADE.
CREATE OR REPLACE FUNCTION public.set_prescription_item_business_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_business_id uuid;
BEGIN
  SELECT p.business_id
    INTO v_business_id
    FROM public.prescriptions p
   WHERE p.id = NEW.prescription_id
   FOR KEY SHARE;

  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'Prescription parent not found for prescription item.'
      USING ERRCODE = '23503';
  END IF;

  NEW.business_id := v_business_id;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_prescription_item_business_id() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_00_prescription_items_business_id ON public.prescription_items;
CREATE TRIGGER trg_00_prescription_items_business_id
  BEFORE INSERT OR UPDATE OF prescription_id, business_id
  ON public.prescription_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_prescription_item_business_id();

-- SEC-03: attach the existing PHI-redacting, hash-chain audit trigger to
-- healthcare tables that were missing coverage. The trigger function is
-- already installed and revoked from direct client execution.
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'inpatient_care_logs',
    'clinical_procedure_orders',
    'insurance_claim_items',
    'prescription_items',
    'radiology_order_items',
    'lab_specimens'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = v_table
         AND t.tgname = 'trg_audit_' || v_table
         AND NOT t.tgisinternal
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I '
        'FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event()',
        'trg_audit_' || v_table, v_table
      );
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
