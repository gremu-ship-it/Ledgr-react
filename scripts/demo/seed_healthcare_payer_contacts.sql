-- ============================================================================
-- Ledgr healthcare demo seed — payer contacts (HEALTH-004 Tier-1 / Tier-3)
-- ----------------------------------------------------------------------------
-- Target business is supplied by the caller in the `ledgr.business_id` setting:
--   select set_config('ledgr.business_id', '<business-uuid>', false);
--
-- Run via scripts/demo/run-seed.mjs:
--   node scripts/demo/run-seed.mjs <business-id> --sql=seed_healthcare_payer_contacts.sql
--
-- WHY: the healthcare billing form issues invoices through Ledgr Invoicing and
-- invoices.contact_id is a NOT NULL FK to public.contacts, but patients and
-- insurance providers are not contacts (HEALTH-004: linkage gap, Option C —
-- by design). This seed provisions the AR contacts a demo clinic needs so the
-- billing form is usable immediately.
--
-- WHAT IT DOES (idempotent; no deletes; no updates to existing contacts):
--   1. One customer contact per patient named "First Last (MRN)" — the
--      MRN-suffix convention the billing page prefill uses. Skipped when a
--      contact with that exact name already exists in the business (even if
--      soft-deleted, to avoid resurrecting or duplicating).
--   2. One customer contact per insurance_provider with contact_id IS NULL,
--      linking it back via insurance_providers.contact_id (the only row
--      updates this seed makes, guarded by contact_id IS NULL). Reuses an
--      existing same-named non-deleted contact when present.
--
-- RLS: run as the database owner via run-seed.mjs (same posture as
-- seed_demo_business.sql).
-- ============================================================================

DO $seed$
DECLARE
  v_business_id      uuid := nullif(current_setting('ledgr.business_id', true), '')::uuid;
  v_patient          record;
  v_provider         record;
  v_contact_id       uuid;
  v_patients_created int  := 0;
  v_providers_linked int  := 0;
BEGIN
  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'Set ledgr.business_id before running the seed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.businesses b
    WHERE b.id = v_business_id AND b.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Business % not found.', v_business_id;
  END IF;

  -- 1. Patient billing contacts: "First Last (MRN)".
  FOR v_patient IN
    SELECT p.id, p.mrn, p.first_name, p.last_name
    FROM public.patients p
    WHERE p.business_id = v_business_id
      AND NOT EXISTS (
        SELECT 1
        FROM public.contacts c
        WHERE c.business_id = v_business_id
          AND c.name = p.first_name || ' ' || p.last_name || ' (' || p.mrn || ')'
      )
    ORDER BY p.mrn
  LOOP
    INSERT INTO public.contacts (business_id, contact_type, name, is_active, wht_exempt, notes)
    VALUES (
      v_business_id,
      'customer',
      v_patient.first_name || ' ' || v_patient.last_name || ' (' || v_patient.mrn || ')',
      true,
      false,
      'Demo seed: patient billing contact for ' || v_patient.mrn || '.'
    );
    v_patients_created := v_patients_created + 1;
  END LOOP;

  -- 2. Insurer contacts for providers that are not linked yet.
  FOR v_provider IN
    SELECT ip.id, ip.name
    FROM public.insurance_providers ip
    WHERE ip.business_id = v_business_id
      AND ip.contact_id IS NULL
    ORDER BY ip.name
  LOOP
    SELECT c.id INTO v_contact_id
    FROM public.contacts c
    WHERE c.business_id = v_business_id
      AND c.name = v_provider.name
      AND c.deleted_at IS NULL
    ORDER BY c.created_at
    LIMIT 1;

    IF v_contact_id IS NULL THEN
      INSERT INTO public.contacts (business_id, contact_type, name, is_active, wht_exempt, notes)
      VALUES (
        v_business_id,
        'customer',
        v_provider.name,
        true,
        false,
        'Demo seed: insurer contact for insurance provider ' || v_provider.id || '.'
      )
      RETURNING id INTO v_contact_id;
    END IF;

    UPDATE public.insurance_providers
    SET contact_id = v_contact_id,
        updated_at = now()
    WHERE id = v_provider.id
      AND contact_id IS NULL;

    IF FOUND THEN
      v_providers_linked := v_providers_linked + 1;
    END IF;
    v_contact_id := NULL;
  END LOOP;

  RAISE NOTICE 'healthcare payer-contact seed: % patient contact(s) created, % provider(s) linked',
    v_patients_created, v_providers_linked;
END
$seed$;