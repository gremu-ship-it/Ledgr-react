-- Retain diagnostic source rows and force read-only table access. The
-- authorized mutation guards and SECURITY DEFINER commands are installed by
-- 20270322000000_healthcare_clinical_lifecycle_hardening.sql.

BEGIN;

-- Keep the foreign-key constraints, but do not let deletion of a patient,
-- visit, business, order, or diagnostic header erase retained clinical data.
DO $$
DECLARE
  fk record;
  definition text;
BEGIN
  FOR fk IN
    SELECT c.conrelid::regclass AS child_table, c.conname, c.oid
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confdeltype = 'c'
       AND c.conrelid IN (
         'public.lab_orders'::regclass,
         'public.lab_order_items'::regclass,
         'public.lab_specimens'::regclass,
         'public.radiology_orders'::regclass,
         'public.radiology_order_items'::regclass
       )
  LOOP
    definition := pg_get_constraintdef(fk.oid);
    definition := regexp_replace(definition, 'ON DELETE CASCADE', 'ON DELETE RESTRICT', 'i');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.child_table, fk.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.child_table, fk.conname, definition);
  END LOOP;
END $$;

-- Remove any legacy or drifted writer policy names, then grant only branch-
-- scoped SELECT. Command functions own every lab/radiology mutation path.
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('lab_orders', 'lab_order_items', 'radiology_orders', 'radiology_order_items')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;

DROP POLICY IF EXISTS lab_orders_select ON public.lab_orders;
DROP POLICY IF EXISTS lab_order_items_select ON public.lab_order_items;
DROP POLICY IF EXISTS radiology_orders_select ON public.radiology_orders;
DROP POLICY IF EXISTS radiology_order_items_select ON public.radiology_order_items;
CREATE POLICY lab_orders_select ON public.lab_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));

CREATE POLICY lab_order_items_select ON public.lab_order_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.lab_orders lo
     WHERE lo.id = lab_order_items.lab_order_id
       AND lo.business_id = lab_order_items.business_id
       AND public.can_access_healthcare_station(lo.business_id, 'lab_read')
       AND public.can_access_healthcare_branch(lo.business_id, lo.branch_id)
  ));

CREATE POLICY radiology_orders_select ON public.radiology_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));

CREATE POLICY radiology_order_items_select ON public.radiology_order_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.radiology_orders ro
     WHERE ro.id = radiology_order_items.radiology_order_id
       AND ro.business_id = radiology_order_items.business_id
       AND public.can_access_healthcare_station(ro.business_id, 'radiology_read')
       AND public.can_access_healthcare_branch(ro.business_id, ro.branch_id)
  ));

NOTIFY pgrst, 'reload schema';
COMMIT;
