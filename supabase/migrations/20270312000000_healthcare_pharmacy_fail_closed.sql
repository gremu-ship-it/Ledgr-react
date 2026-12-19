-- Fail-closed healthcare pharmacy RPCs. Explicit full function bodies based on
-- 20270124000000_healthcare_multi_site_branch_isolation.sql.
-- Missing branch inventory or subledger stock raises and rolls back the whole RPC.

CREATE OR REPLACE FUNCTION public.receive_medication_batch(
  p_business_id       uuid,
  p_medication_name   text,
  p_batch_number      text,
  p_quantity_received numeric,
  p_expiry_date       date,
  p_product_id        uuid DEFAULT NULL,
  p_unit_cost         numeric DEFAULT 0,
  p_received_date     date DEFAULT CURRENT_DATE,
  p_supplier_name     text DEFAULT NULL,
  p_storage_location  text DEFAULT NULL,
  p_notes             text DEFAULT NULL,
  p_branch_id         uuid DEFAULT NULL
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
  IF p_branch_id IS NULL THEN
    RAISE EXCEPTION 'A target healthcare branch is required to receive pharmacy stock.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'You do not have permission to receive pharmacy stock for this branch.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.branches br
     WHERE br.id = p_branch_id
       AND br.business_id = p_business_id
       AND br.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Branch % does not belong to this business.', p_branch_id USING ERRCODE = '22023';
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

  SELECT il.id
    INTO v_location_id
    FROM public.inventory_locations AS il
   WHERE il.business_id = p_business_id
     AND il.branch_id = p_branch_id
     AND il.is_active IS TRUE
   ORDER BY il.is_default DESC, il.created_at ASC
   LIMIT 1;
  IF v_location_id IS NULL THEN
    RAISE EXCEPTION 'No active inventory location exists for the target pharmacy branch.'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.medication_batches (
    business_id,
    branch_id,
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
    p_branch_id,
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
        p_branch_id,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy inventory received (' || v_batch_number || ')',
            'is_debit', true,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'branch_id', p_branch_id,
            'department_id', v_department_id
          ),
          jsonb_build_object(
            'account_id', v_grni_account_id,
            'description', 'GRNI — ' || v_medication_name || ' (' || v_batch_number || ')',
            'is_debit', false,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'branch_id', p_branch_id,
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

REVOKE ALL ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text, uuid
) TO authenticated;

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
  v_effective_branch_id  uuid;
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
         prescription.visit_id,
         prescription.branch_id AS prescription_branch_id
    INTO v_item
    FROM public.prescription_items AS item
    JOIN public.prescriptions AS prescription ON prescription.id = item.prescription_id
   WHERE item.id = p_prescription_item_id
     AND prescription.business_id = p_business_id
   FOR UPDATE OF item, prescription;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prescription item not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_item.prescription_branch_id) THEN
    RAISE EXCEPTION 'You do not have access to dispense for this branch.' USING ERRCODE = '42501';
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
         batch.branch_id,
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
  IF NOT public.can_access_healthcare_branch(p_business_id, v_batch.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to batches in this branch.' USING ERRCODE = '42501';
  END IF;
  IF v_item.prescription_branch_id IS NOT NULL
     AND v_batch.branch_id IS NOT NULL
     AND v_item.prescription_branch_id <> v_batch.branch_id THEN
    RAISE EXCEPTION 'Batch belongs to a different clinic branch than the prescription.' USING ERRCODE = '22023';
  END IF;
  v_effective_branch_id := COALESCE(v_batch.branch_id, v_item.prescription_branch_id);
  IF NOT public.can_access_healthcare_branch(p_business_id, v_effective_branch_id) THEN
    RAISE EXCEPTION 'You do not have access to dispense for this branch.' USING ERRCODE = '42501';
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

  -- FEFO check scoped to the same branch (or NULL branch in single-site clinics).
  IF EXISTS (
    SELECT 1
      FROM public.medication_batches AS earlier
     WHERE earlier.business_id = p_business_id
       AND earlier.branch_id IS NOT DISTINCT FROM v_batch.branch_id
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



  IF v_product_id IS NULL THEN
    RAISE EXCEPTION 'A linked inventory product is required to dispense this medication.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT il.id
    INTO v_location_id
    FROM public.inventory_locations AS il
   WHERE il.business_id = p_business_id
     AND il.branch_id IS NOT DISTINCT FROM v_effective_branch_id
     AND il.is_active IS TRUE
   ORDER BY il.is_default DESC, il.created_at ASC
   LIMIT 1;
  IF v_location_id IS NULL THEN
    RAISE EXCEPTION 'No active inventory location exists for the target pharmacy branch.'
      USING ERRCODE = 'P0002';
  END IF;
  SELECT ib.quantity_on_hand
    INTO v_subledger_qty
    FROM public.inventory_balances AS ib
   WHERE ib.business_id = p_business_id
     AND ib.product_id = v_product_id
     AND ib.location_id = v_location_id
   FOR UPDATE;
  IF NOT FOUND OR COALESCE(v_subledger_qty, 0) < v_quantity THEN
    RAISE EXCEPTION 'Insufficient shared inventory subledger quantity: % on hand, % requested.',
      COALESCE(v_subledger_qty, 0), v_quantity
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.medication_batches
     SET quantity_on_hand = v_remaining,
         product_id = COALESCE(product_id, v_product_id),
         updated_at = now()
   WHERE id = v_batch.id;

  INSERT INTO public.dispensation_records (
    business_id, branch_id, prescription_item_id, batch_id, quantity_dispensed,
    unit_price, dispensed_by, notes
  ) VALUES (
    p_business_id, v_effective_branch_id, v_item.id, v_batch.id, v_quantity,
    COALESCE(v_item.unit_price, 0), v_actor, NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_dispensation_id;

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
        v_effective_branch_id,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_cogs_account_id,
            'description', 'Cost of Drugs Dispensed',
            'is_debit', true,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount,
            'branch_id', v_effective_branch_id,
            'department_id', v_department_id
          ),
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy Inventory relieved on dispense',
            'is_debit', false,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount,
            'branch_id', v_effective_branch_id,
            'department_id', v_department_id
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
    'visitStage', COALESCE(v_visit_stage, 'at_pharmacy'),
    'branchId', v_effective_branch_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dispense_prescription_item(uuid, uuid, uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription_item(uuid, uuid, uuid, numeric, text) TO authenticated;
