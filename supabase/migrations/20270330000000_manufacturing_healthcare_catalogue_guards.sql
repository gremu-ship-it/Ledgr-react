-- Keep healthcare catalogue rows outside generic manufacturing workflows.
-- Browser-side product filters are a usability layer, not an authorization
-- boundary: direct RPC/PostgREST callers must not be able to pass a healthcare
-- product id into a BOM, work order, MRP run, or cost rollup.
--
-- This migration does not rewrite or classify historical products/BOMs. It
-- blocks newly-created or operational use of any non-NULL healthcare_item_type;
-- historical exceptions require an explicit, reviewed classification decision.

BEGIN;

CREATE OR REPLACE FUNCTION public._ledgr_assert_generic_manufacturing_product(
  p_business_id uuid,
  p_product_id uuid
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_healthcare_item_type text;
BEGIN
  IF p_business_id IS NULL OR p_product_id IS NULL THEN
    RETURN;
  END IF;

  SELECT p.healthcare_item_type
    INTO v_healthcare_item_type
    FROM public.products p
   WHERE p.id = p_product_id
     AND p.business_id = p_business_id;

  -- Missing and cross-business references remain the responsibility of the
  -- existing command validation and foreign-key constraints. This helper only
  -- adds the healthcare-domain boundary.
  IF FOUND AND v_healthcare_item_type IS NOT NULL THEN
    RAISE EXCEPTION 'Healthcare catalogue products are not available to manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public._ledgr_assert_generic_manufacturing_product(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._ledgr_assert_generic_manufacturing_bom(
  p_business_id uuid,
  p_bom_id uuid
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_business_id IS NULL OR p_bom_id IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    WITH RECURSIVE bom_graph(bom_id, path, depth) AS (
      SELECT b.id, ARRAY[b.id]::uuid[], 0
        FROM public.manufacturing_boms b
       WHERE b.id = p_bom_id
         AND b.business_id = p_business_id
      UNION ALL
      SELECT child.id, graph.path || child.id, graph.depth + 1
        FROM bom_graph graph
        JOIN public.manufacturing_bom_lines line ON line.bom_id = graph.bom_id
        JOIN public.manufacturing_boms child
          ON child.id = line.component_bom_id
         AND child.business_id = p_business_id
       WHERE graph.depth < 32
         AND NOT child.id = ANY(graph.path)
    )
    SELECT 1
      FROM bom_graph graph
      JOIN public.manufacturing_boms bom ON bom.id = graph.bom_id
      JOIN public.products output
        ON output.id = bom.product_id
       AND output.business_id = p_business_id
     WHERE output.healthcare_item_type IS NOT NULL
        OR EXISTS (
          SELECT 1
            FROM public.manufacturing_bom_lines line
            JOIN public.products component
              ON component.id = line.component_product_id
             AND component.business_id = p_business_id
           WHERE line.bom_id = graph.bom_id
             AND component.healthcare_item_type IS NOT NULL
        )
  ) THEN
    RAISE EXCEPTION 'Healthcare catalogue products are not available to manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public._ledgr_assert_generic_manufacturing_bom(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- The two trusted BOM RPCs execute as their owner, but trigger-level checks
-- also protect any future SECURITY DEFINER writer and platform service role.
CREATE OR REPLACE FUNCTION public.manufacturing_bom_healthcare_catalogue_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business_id uuid;
  v_product_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'manufacturing_boms' THEN
    v_business_id := NEW.business_id;
    v_product_id := NEW.product_id;
    PERFORM public._ledgr_assert_generic_manufacturing_product(v_business_id, v_product_id);
    IF NEW.status = 'active' THEN
      PERFORM public._ledgr_assert_generic_manufacturing_bom(v_business_id, NEW.id);
    END IF;
  ELSE
    SELECT b.business_id
      INTO v_business_id
      FROM public.manufacturing_boms b
     WHERE b.id = NEW.bom_id;
    IF NEW.component_product_id IS NOT NULL THEN
      PERFORM public._ledgr_assert_generic_manufacturing_product(
        v_business_id, NEW.component_product_id
      );
    END IF;
    IF NEW.component_bom_id IS NOT NULL THEN
      SELECT b.product_id
        INTO v_product_id
        FROM public.manufacturing_boms b
       WHERE b.id = NEW.component_bom_id
         AND b.business_id = v_business_id;
      PERFORM public._ledgr_assert_generic_manufacturing_product(v_business_id, v_product_id);
      PERFORM public._ledgr_assert_generic_manufacturing_bom(v_business_id, NEW.component_bom_id);
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.manufacturing_bom_healthcare_catalogue_guard()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_boms_healthcare_catalogue_guard ON public.manufacturing_boms;
CREATE TRIGGER trg_manufacturing_boms_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF business_id, product_id, status
  ON public.manufacturing_boms
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_bom_healthcare_catalogue_guard();
DROP TRIGGER IF EXISTS trg_manufacturing_bom_lines_healthcare_catalogue_guard ON public.manufacturing_bom_lines;
CREATE TRIGGER trg_manufacturing_bom_lines_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF bom_id, component_product_id, component_bom_id
  ON public.manufacturing_bom_lines
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_bom_healthcare_catalogue_guard();

CREATE OR REPLACE FUNCTION public.manufacturing_work_order_healthcare_catalogue_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- Cancellation remains available so a legacy order can be safely unwound,
  -- but it must not be used to retarget or rewrite the protected references.
  IF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' THEN
    IF NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.product_id IS DISTINCT FROM OLD.product_id
       OR NEW.bom_id IS DISTINCT FROM OLD.bom_id THEN
      RAISE EXCEPTION 'Manufacturing references cannot change while cancelling a work order.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  PERFORM public._ledgr_assert_generic_manufacturing_product(
    NEW.business_id, NEW.product_id
  );
  PERFORM public._ledgr_assert_generic_manufacturing_bom(
    NEW.business_id, NEW.bom_id
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.manufacturing_work_order_healthcare_catalogue_guard()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_work_orders_healthcare_catalogue_guard ON public.manufacturing_work_orders;
CREATE TRIGGER trg_manufacturing_work_orders_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF business_id, product_id, bom_id, status
  ON public.manufacturing_work_orders
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_work_order_healthcare_catalogue_guard();

CREATE OR REPLACE FUNCTION public.manufacturing_work_order_line_healthcare_catalogue_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business_id uuid;
  v_bom_id uuid;
BEGIN
  SELECT wo.business_id, wo.bom_id
    INTO v_business_id, v_bom_id
    FROM public.manufacturing_work_orders wo
   WHERE wo.id = NEW.work_order_id;
  PERFORM public._ledgr_assert_generic_manufacturing_product(
    v_business_id, NEW.component_product_id
  );
  PERFORM public._ledgr_assert_generic_manufacturing_bom(v_business_id, v_bom_id);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.manufacturing_work_order_line_healthcare_catalogue_guard()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_work_order_lines_healthcare_catalogue_guard ON public.manufacturing_work_order_lines;
CREATE TRIGGER trg_manufacturing_work_order_lines_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF work_order_id, component_product_id
  ON public.manufacturing_work_order_lines
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_work_order_line_healthcare_catalogue_guard();

CREATE OR REPLACE FUNCTION public.manufacturing_mrp_healthcare_catalogue_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_bom_id uuid;
BEGIN
  IF NEW.demand_inputs IS NOT NULL AND jsonb_typeof(NEW.demand_inputs) = 'array'
     AND EXISTS (
       SELECT 1
         FROM jsonb_to_recordset(NEW.demand_inputs) AS demand(product_id uuid)
         JOIN public.products p
           ON p.id = demand.product_id
          AND p.business_id = NEW.business_id
        WHERE p.healthcare_item_type IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'Healthcare catalogue products are not available to manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;

  -- MRP consumes active work-order and frozen-BOM requirements in addition to
  -- caller-supplied demand. Fail closed if an older open order still points at
  -- a healthcare product; do not silently make a partial recommendation set.
  IF EXISTS (
    SELECT 1
      FROM public.manufacturing_work_orders wo
      JOIN public.manufacturing_work_order_lines wol
        ON wol.work_order_id = wo.id
      JOIN public.products p
        ON p.id = wol.component_product_id
       AND p.business_id = wo.business_id
     WHERE wo.business_id = NEW.business_id
       AND wo.status IN ('released', 'in_progress')
       AND p.healthcare_item_type IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Healthcare catalogue products are not available to manufacturing commands.'
      USING ERRCODE = '42501';
  END IF;

  FOR v_bom_id IN
    SELECT DISTINCT wo.bom_id
      FROM public.manufacturing_work_orders wo
     WHERE wo.business_id = NEW.business_id
       AND wo.status IN ('released', 'in_progress')
  LOOP
    PERFORM public._ledgr_assert_generic_manufacturing_bom(NEW.business_id, v_bom_id);
  END LOOP;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.manufacturing_mrp_healthcare_catalogue_guard()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_mrp_runs_healthcare_catalogue_guard ON public.manufacturing_mrp_runs;
CREATE TRIGGER trg_manufacturing_mrp_runs_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF business_id, demand_inputs
  ON public.manufacturing_mrp_runs
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_mrp_healthcare_catalogue_guard();

CREATE OR REPLACE FUNCTION public.manufacturing_mrp_recommendation_healthcare_catalogue_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public._ledgr_assert_generic_manufacturing_product(
    NEW.business_id, NEW.product_id
  );
  PERFORM public._ledgr_assert_generic_manufacturing_bom(
    NEW.business_id, NEW.bom_id
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.manufacturing_mrp_recommendation_healthcare_catalogue_guard()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_manufacturing_mrp_recommendations_healthcare_catalogue_guard ON public.manufacturing_mrp_recommendations;
CREATE TRIGGER trg_manufacturing_mrp_recommendations_healthcare_catalogue_guard
  BEFORE INSERT OR UPDATE OF business_id, product_id, bom_id
  ON public.manufacturing_mrp_recommendations
  FOR EACH ROW EXECUTE FUNCTION public.manufacturing_mrp_recommendation_healthcare_catalogue_guard();

-- Retain the existing RPC's authenticated-only ACL while refusing to turn an
-- already-present legacy healthcare BOM into a generic manufacturing cost.
CREATE OR REPLACE FUNCTION public.manufacturing_bom_cost(p_bom_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business_id uuid;
  v_total numeric;
BEGIN
  SELECT b.business_id INTO v_business_id
    FROM public.manufacturing_boms b
   WHERE b.id = p_bom_id;
  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'BOM not found' USING ERRCODE = 'P0002';
  END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id = v_business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'Not authorized for this business' USING ERRCODE = '42501';
  END IF;

  PERFORM public._ledgr_assert_generic_manufacturing_bom(v_business_id, p_bom_id);

  -- Preserve the existing recursive material-cost contract. Only the
  -- healthcare-domain assertion above is new; valid multi-level generic BOMs
  -- still multiply each subassembly's selected BOM cost by quantity and scrap.
  WITH RECURSIVE bom_walk(bom_id, multiplier, path, depth) AS (
    SELECT b.id, 1::numeric, ARRAY[b.product_id]::uuid[], 0
      FROM public.manufacturing_boms b
     WHERE b.id = p_bom_id AND b.business_id = v_business_id
    UNION ALL
    SELECT child.id,
           walk.multiplier * line.quantity * (1 + line.scrap_pct / 100),
           walk.path || child.product_id,
           walk.depth + 1
      FROM bom_walk walk
      JOIN public.manufacturing_bom_lines line ON line.bom_id = walk.bom_id
      JOIN public.manufacturing_boms child
        ON child.id = line.component_bom_id
       AND child.business_id = v_business_id
     WHERE line.component_bom_id IS NOT NULL
       AND walk.depth < 32
       AND NOT child.product_id = ANY(walk.path)
  )
  SELECT COALESCE(SUM(
    walk.multiplier * line.quantity * (1 + line.scrap_pct / 100)
      * COALESCE(product.cost_price, 0)
  ), 0)
    INTO v_total
    FROM bom_walk walk
    JOIN public.manufacturing_bom_lines line ON line.bom_id = walk.bom_id
    JOIN public.products product
      ON product.id = line.component_product_id
     AND product.business_id = v_business_id
   WHERE line.component_product_id IS NOT NULL;

  RETURN v_total;
END;
$function$;

COMMENT ON FUNCTION public._ledgr_assert_generic_manufacturing_product(uuid, uuid) IS
  'Private trigger/RPC guard: a non-NULL healthcare catalogue classification cannot be used as a manufacturing product.';
COMMENT ON FUNCTION public._ledgr_assert_generic_manufacturing_bom(uuid, uuid) IS
  'Private trigger/RPC guard: recursively checks a BOM graph for healthcare catalogue products without rewriting historical rows.';

COMMIT;
