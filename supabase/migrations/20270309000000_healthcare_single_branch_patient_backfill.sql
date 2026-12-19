-- Healthcare branch bootstrap and safe legacy branch attribution.
-- This is scoped by operating_models and touches no shared ERP invoice rows.
CREATE OR REPLACE FUNCTION public._hc_provision_default_branch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_branch_id uuid;
  v_active_branch_count integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.operating_models IS NOT DISTINCT FROM OLD.operating_models THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT ('HEALTHCARE' = ANY(COALESCE(NEW.operating_models, ARRAY[]::text[]))) THEN
    RETURN NEW;
  END IF;

  -- Ensure the generic business bootstrap's active inventory location exists
  -- for a healthcare tenant too; this helper is idempotent and scoped here.
  PERFORM public._ledgr_seed_default_inventory_location(NEW.id);

  -- Create a default site only when the healthcare business has no branch rows
  -- at all. Existing inactive/deleted/multi-site setups remain operator-owned.
  IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.business_id = NEW.id) THEN
    INSERT INTO public.branches (business_id, name, code, is_active)
    VALUES (NEW.id, 'Main Branch', 'MAIN', true)
    RETURNING id INTO v_branch_id;
  ELSE
    SELECT (array_agg(b.id ORDER BY b.created_at, b.id))[1], count(*)::integer
      INTO v_branch_id, v_active_branch_count
      FROM public.branches b
     WHERE b.business_id = NEW.id AND b.is_active IS TRUE AND b.deleted_at IS NULL;
    IF v_active_branch_count <> 1 THEN
      v_branch_id := NULL;
    END IF;
  END IF;

  IF v_branch_id IS NOT NULL THEN
    UPDATE public.inventory_locations il
       SET branch_id = v_branch_id
     WHERE il.id = (
       SELECT il2.id FROM public.inventory_locations il2
        WHERE il2.business_id = NEW.id
          AND il2.is_active IS TRUE
          AND il2.branch_id IS NULL
        ORDER BY il2.is_default DESC, il2.created_at, il2.id
        LIMIT 1
     );
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._hc_provision_default_branch() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_hc_provision_default_branch ON public.businesses;
CREATE TRIGGER trg_hc_provision_default_branch
  AFTER INSERT OR UPDATE ON public.businesses
  FOR EACH ROW
  EXECUTE FUNCTION public._hc_provision_default_branch();

DO $backfill$
DECLARE
  v_table text;
  v_ambiguous bigint;
  v_business uuid;
  v_branch uuid;
  v_tables constant text[] := ARRAY[
    'patients', 'patient_visits', 'clinical_consultations', 'prescriptions',
    'lab_orders', 'lab_specimens', 'medication_batches', 'dispensation_records',
    'hospital_wards', 'hospital_beds', 'patient_admissions', 'bed_allocations',
    'inpatient_care_logs', 'radiology_orders', 'clinical_procedure_orders',
    'healthcare_appointments', 'insurance_claims', 'doctor_fee_earnings'
  ];
BEGIN
  -- Bootstrap existing HEALTHCARE businesses with no branch rows. This gives
  -- zero-branch single-site setups an explicit Main Branch before the guarded
  -- backfill; pre-existing inactive/deleted/multi-site configurations aren't
  -- guessed at or overwritten.
  FOR v_business IN
    SELECT b.id
      FROM public.businesses b
     WHERE 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[]))
       AND NOT EXISTS (SELECT 1 FROM public.branches br WHERE br.business_id = b.id)
  LOOP
    PERFORM public._ledgr_seed_default_inventory_location(v_business);
    INSERT INTO public.branches (business_id, name, code, is_active)
    VALUES (v_business, 'Main Branch', 'MAIN', true)
    RETURNING id INTO v_branch;

    UPDATE public.inventory_locations il
       SET branch_id = v_branch
     WHERE il.business_id = v_business
       AND il.is_active IS TRUE
       AND il.branch_id IS NULL
       AND il.id = (
         SELECT il2.id FROM public.inventory_locations il2
          WHERE il2.business_id = v_business
            AND il2.is_active IS TRUE
            AND il2.branch_id IS NULL
          ORDER BY il2.is_default DESC, il2.created_at, il2.id
          LIMIT 1
       );
  END LOOP;

  -- Only healthcare-owned operational tables are backfilled. Invoices are
  -- intentionally excluded: shared ERP records receive separate scoped auth.
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format($sql$
      WITH sole_active_branch AS (
        SELECT b.business_id, (array_agg(b.id))[1] AS branch_id
          FROM public.branches b
          JOIN public.businesses biz ON biz.id = b.business_id
         WHERE 'HEALTHCARE' = ANY(COALESCE(biz.operating_models, ARRAY[]::text[]))
           AND b.is_active IS TRUE AND b.deleted_at IS NULL
         GROUP BY b.business_id
        HAVING count(*) = 1
      )
      UPDATE public.%I target
         SET branch_id = sole_active_branch.branch_id
        FROM sole_active_branch
       WHERE target.business_id = sole_active_branch.business_id
         AND target.branch_id IS NULL
    $sql$, v_table);

    EXECUTE format($sql$
      SELECT count(*)
        FROM public.%I target
        JOIN public.businesses biz ON biz.id = target.business_id
       WHERE target.branch_id IS NULL
         AND 'HEALTHCARE' = ANY(COALESCE(biz.operating_models, ARRAY[]::text[]))
         AND (SELECT count(*) FROM public.branches b
               WHERE b.business_id = target.business_id
                 AND b.is_active IS TRUE AND b.deleted_at IS NULL) > 1
    $sql$, v_table) INTO v_ambiguous;
    IF v_ambiguous > 0 THEN
      RAISE NOTICE 'Healthcare branch backfill left % NULL-branch rows in public.% with multiple active branches; review manually.', v_ambiguous, v_table;
    END IF;
  END LOOP;
END;
$backfill$;
