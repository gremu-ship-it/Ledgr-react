-- Reconcile employees.employee_number uniqueness and trimming at the
-- PostgreSQL boundary with client validation:
--   lower(btrim(employee_number, E' \t\r\n\f\v')) must be non-blank and
--   unique per business.
--
-- Preflighted read-only on production (38 rows, 0 duplicates, 0 blanks/whitespace)
-- and staging (0 rows) before authoring. Fails closed (23505 / 23514) if any
-- un-reconciled database holds conflicting or blank numbers.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.employees
    WHERE employee_number IS NULL
       OR btrim(employee_number, E' \t\r\n\f\v') = ''
  ) THEN
    RAISE EXCEPTION 'Cannot enforce non-blank employee numbers: blank employees.employee_number rows exist.'
      USING ERRCODE = '23514',
            HINT = 'Populate blank employees.employee_number values and retry the migration.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.employees
    GROUP BY business_id, lower(btrim(employee_number, E' \t\r\n\f\v'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce case-insensitive employee-number uniqueness: duplicate employee numbers exist within a business.'
      USING ERRCODE = '23505',
            HINT = 'Reconcile duplicate lower(btrim(employees.employee_number)) values and retry the migration.';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.normalize_employee_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trimmed text;
BEGIN
  IF NEW.employee_number IS NULL THEN
    RAISE EXCEPTION 'Employee number cannot be blank.'
      USING ERRCODE = '23514';
  END IF;
  v_trimmed := btrim(NEW.employee_number, E' \t\r\n\f\v');
  IF v_trimmed = '' THEN
    RAISE EXCEPTION 'Employee number cannot be blank.'
      USING ERRCODE = '23514';
  END IF;
  NEW.employee_number := v_trimmed;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_employee_number() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS employees_normalize_employee_number ON public.employees;
CREATE TRIGGER employees_normalize_employee_number
BEFORE INSERT OR UPDATE OF employee_number ON public.employees
FOR EACH ROW
EXECUTE FUNCTION public.normalize_employee_number();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.employees'::regclass
      AND conname = 'employees_employee_number_nonblank_chk'
  ) THEN
    ALTER TABLE public.employees
      ADD CONSTRAINT employees_employee_number_nonblank_chk
      CHECK (btrim(employee_number, E' \t\r\n\f\v') <> '');
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS employees_business_employee_number_norm_uidx
  ON public.employees (business_id, lower(btrim(employee_number, E' \t\r\n\f\v')));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'employees'
      AND indexname = 'employees_business_employee_number_norm_uidx'
  ) THEN
    RAISE EXCEPTION '20270301000000 post-check FAILED: employees_business_employee_number_norm_uidx missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.employees'::regclass
      AND tgname = 'employees_normalize_employee_number'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION '20270301000000 post-check FAILED: employees_normalize_employee_number trigger missing';
  END IF;
END
$$;
