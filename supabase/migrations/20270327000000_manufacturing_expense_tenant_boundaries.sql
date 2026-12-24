-- Close direct PostgREST mutation paths around versioned manufacturing BOMs
-- and enforce tenant-local product references on BOMs and expense lines.
-- Existing cross-tenant references are preserved for reviewed reconciliation:
-- both composite FKs are NOT VALID (new writes and referenced-row changes are
-- still enforced). No historical rows are rewritten by this migration. Do not
-- VALIDATE either constraint until the following read-only preflight returns
-- zero and every exception is reviewed and remediated with an approved plan:
--
--   SELECT b.id,b.business_id,b.product_id,p.business_id AS product_business_id
--     FROM public.manufacturing_boms b JOIN public.products p ON p.id=b.product_id
--    WHERE b.business_id IS DISTINCT FROM p.business_id;
--   SELECT l.id,l.business_id,l.product_id,p.business_id AS product_business_id
--     FROM public.expense_lines l JOIN public.products p ON p.id=l.product_id
--    WHERE l.product_id IS NOT NULL
--      AND l.business_id IS DISTINCT FROM p.business_id;
--   SELECT bl.id,bl.bom_id,b.business_id,bl.component_product_id,p.business_id AS product_business_id
--     FROM public.manufacturing_bom_lines bl
--     JOIN public.manufacturing_boms b ON b.id=bl.bom_id
--     JOIN public.products p ON p.id=bl.component_product_id
--    WHERE bl.component_product_id IS NOT NULL
--      AND b.business_id IS DISTINCT FROM p.business_id;

BEGIN;

-- PostgreSQL requires a unique key over the exact referenced columns for the
-- composite tenant FKs. products.id remains the primary key; this additional
-- key binds it to its owning business for relational constraints.
CREATE UNIQUE INDEX IF NOT EXISTS products_id_business_id_uq
  ON public.products (id, business_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'manufacturing_boms_product_business_fkey'
       AND conrelid = 'public.manufacturing_boms'::regclass
  ) THEN
    ALTER TABLE public.manufacturing_boms
      ADD CONSTRAINT manufacturing_boms_product_business_fkey
      FOREIGN KEY (product_id, business_id)
      REFERENCES public.products (id, business_id)
      ON DELETE RESTRICT
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'expense_lines_product_business_fkey'
       AND conrelid = 'public.expense_lines'::regclass
  ) THEN
    ALTER TABLE public.expense_lines
      ADD CONSTRAINT expense_lines_product_business_fkey
      FOREIGN KEY (product_id, business_id)
      REFERENCES public.products (id, business_id)
      ON DELETE RESTRICT
      NOT VALID;
  END IF;
END $$;

COMMENT ON CONSTRAINT manufacturing_boms_product_business_fkey ON public.manufacturing_boms IS
  'New BOMs must reference an output product from the same business. NOT VALID preserves legacy rows for reviewed preflight; validate after reconciliation.';
COMMENT ON CONSTRAINT expense_lines_product_business_fkey ON public.expense_lines IS
  'New expense lines must reference a product from the same business. NULL product_id remains valid. NOT VALID preserves legacy rows for reviewed preflight; validate after reconciliation.';

-- BOM writes are commands, not direct table operations. The SECURITY DEFINER
-- save/activate/new-version RPCs run as their trusted owner and retain their
-- existing Enterprise-plan, membership, same-business, and lifecycle checks.
-- Direct authenticated and service-role DML is rejected at the table boundary.
CREATE OR REPLACE FUNCTION public.manufacturing_bom_header_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Manufacturing BOM headers are changed only through authorized manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW.business_id IS DISTINCT FROM OLD.business_id
    OR NEW.product_id IS DISTINCT FROM OLD.product_id
  ) THEN
    RAISE EXCEPTION 'A BOM version identity, tenant, and output product are immutable.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.manufacturing_bom_header_write_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_bom_header_write_guard ON public.manufacturing_boms;
CREATE TRIGGER trg_manufacturing_bom_header_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.manufacturing_boms
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_bom_header_write_guard();

CREATE OR REPLACE FUNCTION public.manufacturing_bom_line_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Manufacturing BOM lines are changed only through authorized manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.manufacturing_bom_line_write_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_bom_lines_write_guard ON public.manufacturing_bom_lines;
CREATE TRIGGER trg_manufacturing_bom_lines_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.manufacturing_bom_lines
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_bom_line_write_guard();

REVOKE INSERT, UPDATE, DELETE ON public.manufacturing_boms, public.manufacturing_bom_lines
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.manufacturing_boms, public.manufacturing_bom_lines TO authenticated;

-- The line validator already checks that a newly referenced component product
-- or subassembly belongs to the parent BOM's business. Prevent a later tenant
-- reassignment of a referenced component from invalidating that relationship.
CREATE OR REPLACE FUNCTION public.prevent_referenced_bom_product_tenant_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.business_id IS DISTINCT FROM OLD.business_id AND (
       EXISTS (
         SELECT 1 FROM public.manufacturing_boms b
          WHERE b.product_id = OLD.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.manufacturing_bom_lines bl
           JOIN public.manufacturing_boms b ON b.id = bl.bom_id
          WHERE bl.component_product_id = OLD.id
       )
  ) THEN
    RAISE EXCEPTION 'A product referenced by a manufacturing BOM cannot be moved to another business.'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.prevent_referenced_bom_product_tenant_change() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_prevent_referenced_bom_product_tenant_change ON public.products;
CREATE TRIGGER trg_prevent_referenced_bom_product_tenant_change
  BEFORE UPDATE OF business_id ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.prevent_referenced_bom_product_tenant_change();

-- Direct authenticated quick-expense writes and save_quick_expense(jsonb) both
-- use expense_lines, so the composite FK protects both paths without duplicating
-- validation in client code. It also prevents a referenced product's tenant
-- from changing under a previously valid line. A NULL product_id is permitted.

NOTIFY pgrst, 'reload schema';
COMMIT;
