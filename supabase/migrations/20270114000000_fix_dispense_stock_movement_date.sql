-- ============================================================================
-- 20270114000000_fix_dispense_stock_movement_date.sql
-- WP-16 (DEF-15): Fix dispense_prescription_item omitting required NOT NULL
-- column `movement_date` when inserting into `public.stock_movements`, lock
-- inventory_balances FOR UPDATE, and atomically post the balanced COGS
-- journal entry (Dr COGS 5100 / Cr Inventory 1141) inside the dispense tx.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.dispense_prescription_item(
  p_business_id          uuid,
  p_prescription_item_id uuid,
  p_batch_id             uuid,
  p_quantity             numeric,
  p_notes                text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_quantity             numeric(14, 2) := round(COALESCE(p_quantity, 0), 2);
  v_item                 record;
  v_batch                record;
  v_remaining            numeric(14, 2);
  v_open_items           integer;
  v_item_dispensed       boolean;
  v_item_remaining       numeric(14, 2);
  v_prescription_state   text;
  v_visit_id             uuid;
  v_visit_stage          text;
  v_dispensation_id      uuid;
  v_product_id           uuid;
  v_unit_cost            numeric(14, 2) := 0;
  v_cogs_amount          numeric(14, 2) := 0;
  v_location_id          uuid;
  v_subledger_qty        numeric(14, 2) := 0;
  v_inventory_account_id uuid;
  v_cogs_account_id      uuid;
  v_department_id        uuid;
  v_currency             text := 'MWK';
  v_journal_entry_id     uuid;
  v_movement_date        date := now()::date;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to dispense medication.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_prescription_item_id IS NULL OR p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Business, prescription item and batch are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'pharmacy_write') THEN
    RAISE EXCEPTION 'You do not have access to dispense for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_quantity <= 0 THEN
    RAISE EXCEPTION 'Dispensing quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  SELECT item.id,
         item.prescription_id,
         item.product_id,
         item.medication_name,
         item.quantity,
         item.quantity_dispensed,
         item.unit_price,
         item.is_dispensed,
         prescription.status AS prescription_status,
         prescription.visit_id
    INTO v_item
    FROM public.prescription_items AS item
    JOIN public.prescriptions AS prescription ON prescription.id = item.prescription_id
   WHERE item.id = p_prescription_item_id
     AND prescription.business_id = p_business_id
   FOR UPDATE OF item, prescription;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prescription item not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_item.is_dispensed THEN
    RAISE EXCEPTION 'This prescription item has already been dispensed.' USING ERRCODE = '23505';
  END IF;
  IF v_item.prescription_status NOT IN ('pending', 'partially_dispensed') THEN
    RAISE EXCEPTION 'This prescription is no longer open for dispensing.' USING ERRCODE = '22023';
  END IF;
  IF v_quantity > round(v_item.quantity - COALESCE(v_item.quantity_dispensed, 0), 2) THEN
    RAISE EXCEPTION 'Quantity % exceeds the % still owed on this line.',
      v_quantity, round(v_item.quantity - COALESCE(v_item.quantity_dispensed, 0), 2)
      USING ERRCODE = '22023';
  END IF;

  v_visit_id := v_item.visit_id;
  SELECT visit.stage INTO v_visit_stage
    FROM public.patient_visits AS visit
   WHERE visit.id = v_visit_id
     AND visit.business_id = p_business_id;

  SELECT batch.id,
         batch.product_id,
         batch.medication_name,
         batch.quantity_on_hand,
         batch.unit_cost,
         batch.expiry_date
    INTO v_batch
    FROM public.medication_batches AS batch
   WHERE batch.id = p_batch_id
     AND batch.business_id = p_business_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Medication batch not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_batch.expiry_date <= CURRENT_DATE THEN
    RAISE EXCEPTION 'Batch % expired on %.', v_batch.medication_name, v_batch.expiry_date
      USING ERRCODE = '22023';
  END IF;
  IF lower(btrim(v_batch.medication_name)) <> lower(btrim(v_item.medication_name)) THEN
    RAISE EXCEPTION 'Batch % does not match the prescribed medication %.',
      v_batch.medication_name, v_item.medication_name
      USING ERRCODE = '22023';
  END IF;
  IF v_batch.quantity_on_hand < v_quantity THEN
    RAISE EXCEPTION 'Insufficient stock: % on hand, % requested.',
      v_batch.quantity_on_hand, v_quantity
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.medication_batches AS earlier
     WHERE earlier.business_id = p_business_id
       AND lower(btrim(earlier.medication_name)) = lower(btrim(v_item.medication_name))
       AND earlier.id <> v_batch.id
       AND earlier.quantity_on_hand > 0
       AND earlier.expiry_date > CURRENT_DATE
       AND earlier.expiry_date < v_batch.expiry_date
  ) THEN
    RAISE EXCEPTION 'Use the earliest-expiring batch of % first.', v_item.medication_name
      USING ERRCODE = '22023';
  END IF;

  v_remaining := round(v_batch.quantity_on_hand - v_quantity, 2);
  v_product_id := COALESCE(v_batch.product_id, v_item.product_id);
  IF v_product_id IS NULL THEN
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.business_id = p_business_id
       AND p.deleted_at IS NULL
       AND lower(btrim(p.name)) = lower(btrim(v_item.medication_name))
     ORDER BY p.is_active DESC, p.created_at ASC
     LIMIT 1;
  END IF;

  v_unit_cost := round(COALESCE(v_batch.unit_cost, 0), 2);
  IF v_unit_cost = 0 AND v_product_id IS NOT NULL THEN
    SELECT round(COALESCE(p.purchase_price, p.cost_price, 0), 2)
      INTO v_unit_cost
      FROM public.products AS p
     WHERE p.id = v_product_id
       AND p.business_id = p_business_id;
    v_unit_cost := COALESCE(v_unit_cost, 0);
  END IF;
  v_cogs_amount := round(v_quantity * v_unit_cost, 2);

  UPDATE public.medication_batches
     SET quantity_on_hand = v_remaining,
         product_id = COALESCE(product_id, v_product_id),
         updated_at = now()
   WHERE id = v_batch.id;

  INSERT INTO public.dispensation_records (
    business_id, prescription_item_id, batch_id, quantity_dispensed,
    unit_price, dispensed_by, notes
  ) VALUES (
    p_business_id, v_item.id, v_batch.id, v_quantity,
    COALESCE(v_item.unit_price, 0), v_actor, NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_dispensation_id;

  -- Sync inventory subledger when a product and default warehouse location carry stock.
  IF v_product_id IS NOT NULL THEN
    SELECT il.id
      INTO v_location_id
      FROM public.inventory_locations AS il
     WHERE il.business_id = p_business_id
       AND il.is_active = true
     ORDER BY il.is_default DESC, il.created_at ASC
     LIMIT 1;

    IF v_location_id IS NOT NULL THEN
      SELECT COALESCE(ib.quantity_on_hand, 0)
        INTO v_subledger_qty
        FROM public.inventory_balances AS ib
       WHERE ib.business_id = p_business_id
         AND ib.product_id = v_product_id
         AND ib.location_id = v_location_id
       FOR UPDATE;

      IF COALESCE(v_subledger_qty, 0) >= v_quantity THEN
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
          'sale',
          v_movement_date,
          -v_quantity,
          v_unit_cost,
          'RX-' || left(v_dispensation_id::text, 8),
          'Pharmacy dispense: ' || v_item.medication_name,
          'dispensation',
          v_dispensation_id,
          v_actor
        );
      END IF;
    END IF;
  END IF;

  -- Atomically post balanced COGS journal (Dr COGS 5100 / Cr Inventory 1141) when COA exists.
  IF v_cogs_amount > 0 THEN
    IF v_product_id IS NOT NULL THEN
      SELECT p.inventory_account_id, p.cogs_account_id, p.department_id
        INTO v_inventory_account_id, v_cogs_account_id, v_department_id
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

    IF v_cogs_account_id IS NULL THEN
      SELECT a.id INTO v_cogs_account_id
        FROM public.accounts AS a
       WHERE a.business_id = p_business_id
         AND a.code = '5100'
         AND a.is_active = true
         AND a.is_group = false
         AND a.deleted_at IS NULL
       LIMIT 1;
    END IF;

    IF v_inventory_account_id IS NOT NULL AND v_cogs_account_id IS NOT NULL THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_entry_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'dispense:' || v_dispensation_id::text || ':cogs',
        v_movement_date,
        CASE
          WHEN NULLIF(btrim(COALESCE(p_notes, '')), '') IS NOT NULL
            THEN 'Cost of drugs dispensed — ' || btrim(p_notes)
          ELSE 'Cost of drugs dispensed (' || left(v_dispensation_id::text, 8) || ')'
        END,
        'dispensation',
        v_dispensation_id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        NULL,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_cogs_account_id,
            'description', 'Cost of Drugs Dispensed',
            'is_debit', true,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount
          ),
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy Inventory relieved on dispense',
            'is_debit', false,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount
          )
        )
      );

      UPDATE public.dispensation_records
         SET journal_entry_id = v_journal_entry_id
       WHERE id = v_dispensation_id
         AND business_id = p_business_id;
    END IF;
  END IF;

  UPDATE public.prescription_items
     SET quantity_dispensed = round(quantity_dispensed + v_quantity, 2),
         is_dispensed = (quantity_dispensed + v_quantity >= quantity),
         product_id = COALESCE(product_id, v_product_id),
         dispensed_at = CASE
           WHEN quantity_dispensed + v_quantity >= quantity THEN now()
           ELSE dispensed_at
         END
   WHERE id = v_item.id
   RETURNING is_dispensed, round(quantity - quantity_dispensed, 2)
     INTO v_item_dispensed, v_item_remaining;

  SELECT COUNT(*)::integer
    INTO v_open_items
    FROM public.prescription_items
   WHERE prescription_id = v_item.prescription_id
     AND is_dispensed = false;

  IF v_open_items = 0 THEN
    UPDATE public.prescriptions
       SET status = 'dispensed',
           dispensed_at = now(),
           dispensed_by = v_actor
     WHERE id = v_item.prescription_id
     RETURNING status INTO v_prescription_state;

    IF v_visit_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
        FROM public.prescriptions AS other
        JOIN public.prescription_items AS other_item
          ON other_item.prescription_id = other.id
       WHERE other.visit_id = v_visit_id
         AND other.business_id = p_business_id
         AND other.id <> v_item.prescription_id
         AND other.status IN ('pending', 'partially_dispensed')
         AND other_item.is_dispensed = false
    ) THEN
      UPDATE public.patient_visits
         SET stage = 'in_billing'
       WHERE id = v_visit_id
         AND business_id = p_business_id
         AND stage NOT IN ('in_billing', 'admitted', 'completed', 'cancelled')
       RETURNING stage INTO v_visit_stage;
    END IF;
  ELSE
    UPDATE public.prescriptions
       SET status = 'partially_dispensed'
     WHERE id = v_item.prescription_id
     RETURNING status INTO v_prescription_state;
  END IF;

  RETURN jsonb_build_object(
    'dispensationId', v_dispensation_id,
    'prescriptionItemId', v_item.id,
    'batchId', v_batch.id,
    'productId', v_product_id,
    'unitCost', v_unit_cost,
    'cogsAmount', v_cogs_amount,
    'journalEntryId', v_journal_entry_id,
    'quantityDispensed', v_quantity,
    'batchQuantityRemaining', v_remaining,
    'prescriptionStatus', v_prescription_state,
    'itemFullyDispensed', v_item_dispensed,
    'quantityRemainingOnItem', GREATEST(v_item_remaining, 0),
    'visitStage', COALESCE(v_visit_stage, 'at_pharmacy')
  );
END;
$function$;
