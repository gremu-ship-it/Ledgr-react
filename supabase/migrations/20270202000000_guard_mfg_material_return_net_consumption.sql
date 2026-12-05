-- MFG-001 — Material returns are bounded by the current net consumption for
-- the exact work-order/component line.  The original command clamped the
-- counter at zero but still created stock, a material transaction and a journal
-- at the requested over-return quantity.  This replacement locks both the
-- work-order and component line before reading the available quantity so two
-- independent return submissions cannot cumulatively exceed the same balance.
--
-- The refusal is deliberately before the period check and every mutation.  A
-- request above the net consumed quantity therefore exits with SQLSTATE 22023
-- and creates no material transaction, stock movement, journal entry, or audit
-- row.  Normal partial returns and the existing completed/cancelled lifecycle
-- refusals remain unchanged.

CREATE OR REPLACE FUNCTION public.manufacturing_wo_record_return(
  p_work_order_id uuid,
  p_run_id        uuid,
  p_component_id  uuid,
  p_quantity      numeric,
  p_to_location_id uuid,
  p_notes         text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wo public.manufacturing_work_orders%rowtype;
  v_line public.manufacturing_work_order_lines%rowtype;
  v_actor uuid;
  v_date date := current_date;
  v_to uuid;
  v_branch uuid;
  v_unit numeric;
  v_txn_id uuid;
BEGIN
  IF COALESCE(p_quantity, 0) <= 0 THEN
    RAISE EXCEPTION 'The quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  -- This lock also serialises against consumption, completion and cancellation
  -- for the work order.  Lock the exact component line below before calculating
  -- the returnable balance, rather than relying on a later UPDATE predicate.
  SELECT * INTO v_wo FROM public.manufacturing_work_orders
   WHERE id = p_work_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Work order not found.' USING ERRCODE = 'P0002';
  END IF;
  v_actor := public._mfg_wo_writer(v_wo.business_id, 'record a material return');

  IF v_wo.status NOT IN ('released', 'in_progress') THEN
    RAISE EXCEPTION 'Materials can only be returned against a released or in-progress work order; this one is %.', v_wo.status
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_line
    FROM public.manufacturing_work_order_lines
   WHERE work_order_id = p_work_order_id
     AND component_product_id = p_component_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That product is not a component of this work order.' USING ERRCODE = '22023';
  END IF;

  -- actual_quantity_consumed is the line's current net consumption: every
  -- successful return subtracts from it and the non-negative CHECK remains a
  -- defence-in-depth invariant.  Holding the row lock means a waiting second
  -- submission re-reads the first committed return before this comparison.
  IF p_quantity > v_line.actual_quantity_consumed THEN
    RAISE EXCEPTION
      'The material return quantity % exceeds the net consumed quantity % for this work-order component.',
      p_quantity, v_line.actual_quantity_consumed
      USING ERRCODE = '22023';
  END IF;

  v_to := COALESCE(p_to_location_id, v_wo.from_location_id,
                   public._mfg_wo_location(v_wo.business_id, 'raw_materials_store'));
  SELECT l.branch_id INTO v_branch FROM public.inventory_locations l WHERE l.id = v_to;
  SELECT purchase_price INTO v_unit FROM public.products WHERE id = p_component_id;

  PERFORM public._ledgr_assert_period_open(v_wo.business_id, v_date, 'Material return');

  UPDATE public.manufacturing_work_order_lines
     SET actual_quantity_consumed = actual_quantity_consumed - p_quantity,
         updated_at = now()
   WHERE id = v_line.id;

  INSERT INTO public.manufacturing_material_transactions
    (work_order_id, run_id, component_product_id, quantity, transaction_type,
     to_location_id, recorded_by, notes)
  VALUES
    (p_work_order_id, p_run_id, p_component_id, p_quantity, 'return',
     v_to, v_actor, NULLIF(btrim(COALESCE(p_notes, '')), ''))
  RETURNING id INTO v_txn_id;

  -- Inbound: positive quantity.
  PERFORM public._mfg_wo_movement(
    v_wo.business_id, p_component_id, v_to, 'manufacturing_return',
    v_date, p_quantity, COALESCE(v_unit, 0), p_work_order_id,
    v_wo.work_order_number, 'Work order ' || v_wo.work_order_number || ' — material return', v_actor);

  PERFORM public._mfg_wo_post_entry(
    v_wo.business_id,
    'mfg_wo:' || p_work_order_id::text || ':return:' || v_txn_id::text,
    v_date,
    'Work order ' || v_wo.work_order_number || ' — materials returned from production',
    p_work_order_id::text, v_branch,
    public._mfg_wo_stock_account(v_wo.business_id, '1143', '1141', 'Raw Materials'),
    public._mfg_wo_wip_account(v_wo.business_id),
    round(p_quantity * COALESCE(v_unit, 0), 2),
    'Raw materials returned', 'WIP reduced by the return');

  RETURN v_txn_id;
END;
$$;

COMMENT ON FUNCTION public.manufacturing_wo_record_return(uuid, uuid, uuid, numeric, uuid, text) IS
  'Records a material return for an authorised work-order writer. Locks the work order and component line, then refuses any quantity above current net consumption with SQLSTATE 22023 before writes; normal partial returns remain event-sourced.';

REVOKE ALL ON FUNCTION public.manufacturing_wo_record_return(uuid, uuid, uuid, numeric, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manufacturing_wo_record_return(uuid, uuid, uuid, numeric, uuid, text)
  TO authenticated, service_role;
