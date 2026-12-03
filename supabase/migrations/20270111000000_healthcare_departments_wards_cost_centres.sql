-- ============================================================================
-- HEALTHCARE: WARDS & CLINICAL DEPARTMENTS AS COST & REVENUE CENTRES
-- ============================================================================
-- Separates physical campuses (`branches`) from hospital cost/revenue centres
-- (`departments` + `hospital_wards`):
--   1. `departments` gains `parent_department_id` (self-FK for hierarchies such
--      as Nursing Department -> Labour Ward) and `centre_type` (`department`,
--      `ward`, `clinical_unit`, `diagnostic_unit`, `support`).
--   2. `hospital_wards` gains `department_id` linking each physical ward to its
--      cost/revenue centre in `departments`.
--   3. `invoice_lines` and `products` gain optional `department_id` so clinic
--      bills and catalogue items can attribute revenue by department/ward
--      (e.g. Labour Ward bed stay vs. Pharmacy vs. Lab on one patient visit).
--
-- Idempotent and additive: safe across fresh migration replays and staging/prod.
-- ============================================================================

-- ── 1. Hierarchical & typed cost/revenue centres on departments ─────────────
ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS parent_department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL;

ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS centre_type TEXT NOT NULL DEFAULT 'department';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'departments_centre_type_check'
       AND conrelid = 'public.departments'::regclass
  ) THEN
    ALTER TABLE public.departments
      ADD CONSTRAINT departments_centre_type_check
      CHECK (centre_type IN ('department', 'ward', 'clinical_unit', 'diagnostic_unit', 'support'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'departments_no_self_parent_check'
       AND conrelid = 'public.departments'::regclass
  ) THEN
    ALTER TABLE public.departments
      ADD CONSTRAINT departments_no_self_parent_check
      CHECK (parent_department_id IS NULL OR parent_department_id <> id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_departments_parent
  ON public.departments (business_id, parent_department_id);

-- ── 2. Link hospital wards to their cost & revenue centre ───────────────────
ALTER TABLE public.hospital_wards
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_hospital_wards_department
  ON public.hospital_wards (business_id, department_id);

-- ── 3. Per-line cost/revenue centre attribution on invoice lines & catalogue ─
ALTER TABLE public.invoice_lines
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_invoice_lines_department
  ON public.invoice_lines (business_id, department_id);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_department
  ON public.products (business_id, department_id);
