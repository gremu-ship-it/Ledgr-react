-- ============================================================================
-- 20270122000000_healthcare_atomic_receive_medication_batch.sql
-- WP-06 (DEF-04e): Atomic receive_medication_batch RPC so batch creation,
-- inventory subledger movement (stock_movements + inventory_balances), and
-- balanced Dr 1141 Inventory / Cr 2114 GRNI journal posting succeed or roll
-- back together (including trg_aa_period_lock on closed accounting periods).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.receive_medication_batch(
  p_business_id      uuid,
  p_medication_name  text,
  p_batch_number     text,
  p_quantity_received numeric,
  p_expiry_date      date,
  p_product_id       uuid DEFAULT NULL,
  p_unit_cost        numeric DEFAULT 0,
  p_received_date    date DEFAULT CURRENT_DATE,
  p_supplier_name    text DEFAULT NULL,
  p_storage_location text DEFAULT NULL,
  p_notes            text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_medication_name      text := NULLIF(btrim(COALESCE(p_medication_name, '')), '');
  v_batch_number         text := NULLIF(btrim(COALESCE(p_batch_number, '')), '');
  v_quantity             numeric(14, 2) := round(COALESCE(p_quantity_received, 0), 2);
  v_unit_cost            numeric(14, 3) := round(COALESCE(p_unit_cost, 0), 3);
  v_received_date        date := COALESCE(p_received_date, CURRENT_DATE);
  v_product_id           uuid := p_product_id;
  v_location_id          uuid;
  v_inventory_account_id uuid;
  v_grni_account_id      uuid;
  v_department_id        uuid;
  v_currency             text := 'MWK';
  v_total_cost           numeric(14, 2);
  v_journal_entry_id     uuid;
  v_batch                public.medication_batches%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to receive medication.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'A business is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'pharmacy_write') THEN
    RAISE EXCEPTION 'You do not have permission to receive pharmacy stock for this business.'
      USING ERRCODE = '42501';
  END IF;
  IF v_medication_name IS NULL THEN
    RAISE EXCEPTION 'A medication name is required.' USING ERRCODE = '22023';
  END IF;
  IF v_batch_number IS NULL THEN
    RAISE EXCEPTION 'A batch number is required.' USING ERRCODE = '22023';
  END IF;
  IF p_expiry_date IS NULL THEN
    RAISE EXCEPTION 'An expiry date is required.' USING ERRCODE = '22023';
  END IF;
  IF p_expiry_date <= CURRENT_DATE THEN
    RAISE EXCEPTION 'This batch has already expired and cannot be received.'
      USING ERRCODE = '22023';
  END IF;
  IF v_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;
  IF v_unit_cost < 0 THEN
    RAISE EXCEPTION 'Unit cost cannot be negative.' USING ERRCODE = '22023';
  END IF;

  IF v_product_id IS NOT NULL THEN
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.id = v_product_id
       AND p.business_id = p_business_id
       AND p.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked medication product was not found in this business.'
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.business_id = p_business_id
       AND lower(btrim(p.name)) = lower(v_medication_name)
       AND p.deleted_at IS NULL
     ORDER BY p.is_active DESC, p.created_at ASC
     LIMIT 1;
  END IF;

  INSERT INTO public.medication_batches (
    business_id,
    product_id,
    medication_name,
    batch_number,
    quantity_received,
    quantity_on_hand,
    unit_cost,
    expiry_date,
    received_date,
    supplier_name,
    storage_location,
    notes,
    created_by
  ) VALUES (
    p_business_id,
    v_product_id,
    v_medication_name,
    v_batch_number,
    v_quantity,
    v_quantity,
    round(v_unit_cost, 2),
    p_expiry_date,
    v_received_date,
    NULLIF(btrim(COALESCE(p_supplier_name, '')), ''),
    NULLIF(btrim(COALESCE(p_storage_location, '')), ''),
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    v_actor
  )
  RETURNING * INTO v_batch;

  IF v_product_id IS NOT NULL THEN
    SELECT il.id
      INTO v_location_id
      FROM public.inventory_locations AS il
     WHERE il.business_id = p_business_id
       AND il.is_active = true
     ORDER BY il.is_default DESC, il.created_at ASC
     LIMIT 1;

    IF v_location_id IS NOT NULL THEN
      INSERT INTO public.stock_movements (
        business_id,
        product_id,
        location_id,
        movement_type,
        movement_date,
        quantity,
        unit_cost,
        reference,
        notes,
        source_type,
        source_id,
        created_by
      ) VALUES (
        p_business_id,
        v_product_id,
        v_location_id,
        'purchase',
        v_received_date,
        v_quantity,
        round(v_unit_cost, 2),
        'BATCH-' || v_batch_number,
        'Medication batch received: ' || v_medication_name,
        'medication_batch',
        v_batch.id,
        v_actor
      );
    END IF;
  END IF;

  v_total_cost := round(v_quantity * v_unit_cost, 2);
  IF v_total_cost > 0 THEN
    IF v_product_id IS NOT NULL THEN
      SELECT p.inventory_account_id, p.department_id
        INTO v_inventory_account_id, v_department_id
        FROM public.products AS p
       WHERE p.id = v_product_id
         AND p.business_id = p_business_id;
    END IF;

    IF v_inventory_account_id IS NULL THEN
      SELECT a.id INTO v_inventory_account_id
        FROM public.accounts AS a
       WHERE a.business_id = p_business_id
         AND a.code = '1141'
         AND a.is_active = true
         AND a.is_group = false
         AND a.deleted_at IS NULL
       LIMIT 1;
    END IF;

    SELECT a.id INTO v_grni_account_id
      FROM public.accounts AS a
     WHERE a.business_id = p_business_id
       AND a.code = '2114'
       AND a.is_active = true
       AND a.is_group = false
       AND a.deleted_at IS NULL
     LIMIT 1;

    IF v_inventory_account_id IS NOT NULL AND v_grni_account_id IS NOT NULL THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_entry_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'med_batch:' || v_batch.id::text || ':receipt',
        v_received_date,
        'Pharmacy stock receipt: ' || v_medication_name || ' (' || v_batch_number || ')',
        'medication_batch',
        v_batch.id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        NULL,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy inventory received (' || v_batch_number || ')',
            'is_debit', true,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'department_id', v_department_id
          ),
          jsonb_build_object(
            'account_id', v_grni_account_id,
            'description', 'GRNI — ' || v_medication_name || ' (' || v_batch_number || ')',
            'is_debit', false,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'department_id', v_department_id
          )
        )
      );

      UPDATE public.medication_batches
         SET journal_entry_id = v_journal_entry_id,
             updated_at = now()
       WHERE id = v_batch.id
         AND business_id = p_business_id
       RETURNING * INTO v_batch;
    END IF;
  END IF;

  RETURN to_jsonb(v_batch);
END;
$function$;

COMMENT ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text
) IS
  'WP-06 (DEF-04e): Atomically creates a medication_batches row, records stock_movements (purchase) when linked to a product & active location, and posts Dr 1141 Inventory / Cr 2114 GRNI via _ledgr_post_entry_keyed inside one transaction.';

REVOKE ALL ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text
) TO authenticated;
