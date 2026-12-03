-- WP-19a (DEF-18a + DEF-19):
--   1. Idempotently add healthcare realtime operational tables to the
--      `supabase_realtime` publication (when that publication exists in the
--      target cluster), matching production's out-of-band publication setup
--      and preventing 42710 duplicate-object errors.
--   2. Add configurable healthcare billing tax policy columns on
--      `public.businesses` so clinics outside statutory VAT-exempt medical
--      jurisdictions (or clinics selling taxable OTC pharmacy / device lines)
--      resolve rates through `public.tax_configurations` and
--      `public.products.sales_tax_code` instead of a hardcoded 0% rate.

-- ---------------------------------------------------------------------------
-- 1. Idempotent supabase_realtime publication registration (DEF-18a)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'medication_batches',
    'stock_movements',
    'products',
    'patient_visits',
    'prescriptions',
    'lab_orders',
    'radiology_orders'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_table IN ARRAY v_tables LOOP
      IF EXISTS (
        SELECT 1
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = v_table
          AND c.relkind = 'r'
      ) AND NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_table
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
      END IF;
    END LOOP;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. Configurable healthcare billing tax policy on businesses (DEF-19)
-- ---------------------------------------------------------------------------
ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS healthcare_tax_mode text NOT NULL DEFAULT 'exempt',
  ADD COLUMN IF NOT EXISTS healthcare_taxable_categories text[] NOT NULL DEFAULT ARRAY[]::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_healthcare_tax_mode_chk'
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_healthcare_tax_mode_chk
      CHECK (healthcare_tax_mode IN ('exempt', 'product_tax_codes', 'standard_vat'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_healthcare_taxable_categories_chk'
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_healthcare_taxable_categories_chk
      CHECK (
        healthcare_taxable_categories <@ ARRAY[
          'consultation',
          'laboratory',
          'radiology',
          'pharmacy',
          'procedure',
          'accommodation'
        ]::text[]
      );
  END IF;
END
$$;

COMMENT ON COLUMN public.businesses.healthcare_tax_mode IS
  'Healthcare billing tax policy: exempt (default statutory medical VAT exemption, 0%), product_tax_codes (apply tax_configurations rates to products.sales_tax_code / healthcare_taxable_categories), or standard_vat (apply business standard VAT rate when vat_registered).';

COMMENT ON COLUMN public.businesses.healthcare_taxable_categories IS
  'Healthcare billing categories subject to standard VAT under product_tax_codes or standard_vat tax mode.';
