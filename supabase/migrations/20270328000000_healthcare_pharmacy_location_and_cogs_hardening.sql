-- A stored batch location is authoritative. Never infer a legacy lot's
-- physical location during an UPDATE or a dispense; a reviewed command must
-- reconcile a NULL legacy location before stock can move.
-- Costed dispensing, stock movement, dispensation, prescription state and COGS
-- posting remain one PostgreSQL transaction.
-- Run the read-only location preflight after migration 20270324000000 adds
-- location_id and before this migration is applied / pharmacy dispensing resumes.
-- That column is added NULL for every historical batch; reconcile results with
-- an authorized physical count and chart-of-accounts owner before rollout.
-- Never infer a location from the current default store:
--   SELECT b.id,b.business_id,b.branch_id,b.product_id,b.quantity_on_hand,b.location_id
--     FROM public.medication_batches b
--     LEFT JOIN public.inventory_locations il
--       ON il.id=b.location_id AND il.business_id=b.business_id
--      AND il.branch_id IS NOT DISTINCT FROM b.branch_id AND il.is_active IS TRUE
--    WHERE b.quantity_on_hand>0 AND (b.location_id IS NULL OR il.id IS NULL);
--   SELECT id,business_id,branch_id,quantity_on_hand,product_id
--     FROM public.medication_batches WHERE quantity_on_hand>0 AND branch_id IS NULL;
-- Positive costed batches without a same-business product link or with
-- incomplete inventory / COGS accounts also need review before use:
--   SELECT b.id,b.business_id,b.product_id,b.unit_cost,
--          p.inventory_account_id,p.cogs_account_id
--     FROM public.medication_batches b
--     LEFT JOIN public.products p ON p.id=b.product_id AND p.business_id=b.business_id
--    WHERE b.quantity_on_hand>0 AND b.unit_cost>0
--      AND (p.id IS NULL
--        OR (p.inventory_account_id IS NULL AND NOT EXISTS (
--             SELECT 1 FROM public.accounts a WHERE a.business_id=b.business_id AND a.code='1141'
--               AND a.is_active AND NOT a.is_group AND a.deleted_at IS NULL))
--        OR (p.inventory_account_id IS NOT NULL AND NOT EXISTS (
--             SELECT 1 FROM public.accounts a WHERE a.id=p.inventory_account_id
--               AND a.business_id=b.business_id AND a.is_active AND NOT a.is_group AND a.deleted_at IS NULL))
--        OR (p.cogs_account_id IS NULL AND NOT EXISTS (
--             SELECT 1 FROM public.accounts a WHERE a.business_id=b.business_id AND a.code='5100'
--               AND a.is_active AND NOT a.is_group AND a.deleted_at IS NULL))
--        OR (p.cogs_account_id IS NOT NULL AND NOT EXISTS (
--             SELECT 1 FROM public.accounts a WHERE a.id=p.cogs_account_id
--               AND a.business_id=b.business_id AND a.is_active AND NOT a.is_group AND a.deleted_at IS NULL)));

BEGIN;

-- Replace the legacy receipt overload: every new batch must carry an explicit
-- catalogue product id and an explicit, active location in the selected branch.
-- No product-name lookup or branch-default location inference is permitted.
DROP FUNCTION IF EXISTS public.receive_medication_batch(
  uuid,text,text,numeric,date,uuid,numeric,date,text,text,text,uuid
);
CREATE OR REPLACE FUNCTION public.receive_medication_batch(
  p_business_id       uuid,
  p_medication_name   text,
  p_batch_number      text,
  p_quantity_received numeric,
  p_expiry_date       date,
  p_product_id        uuid,
  p_location_id       uuid,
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
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_medication_name      text := NULLIF(btrim(COALESCE(p_medication_name,'')), '');
  v_batch_number         text := NULLIF(btrim(COALESCE(p_batch_number,'')), '');
  v_quantity             numeric(14,2) := round(COALESCE(p_quantity_received,0),2);
  v_unit_cost            numeric(14,3) := round(COALESCE(p_unit_cost,0),3);
  v_received_date        date := COALESCE(p_received_date,CURRENT_DATE);
  v_product_id           uuid := p_product_id;
  v_location_id          uuid;
  v_inventory_account_id uuid;
  v_grni_account_id      uuid;
  v_department_id        uuid;
  v_currency             text := 'MWK';
  v_total_cost           numeric(14,2);
  v_journal_entry_id     uuid;
  v_batch                public.medication_batches%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to receive medication.' USING ERRCODE='42501';
  END IF;
  IF p_business_id IS NULL OR p_branch_id IS NULL THEN
    RAISE EXCEPTION 'A business and target healthcare branch are required.' USING ERRCODE='22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'pharmacy_write')
     OR NOT public.can_access_healthcare_branch(p_business_id,p_branch_id) THEN
    RAISE EXCEPTION 'Not authorized to receive pharmacy stock for this business and branch.' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.branches br
     WHERE br.id=p_branch_id AND br.business_id=p_business_id
       AND br.is_active IS TRUE AND br.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The target healthcare branch is not active in this business.' USING ERRCODE='23503';
  END IF;
  IF p_location_id IS NULL THEN
    RAISE EXCEPTION 'Select an explicit pharmacy inventory location; branch defaults are not used.' USING ERRCODE='22023';
  END IF;
  SELECT il.id INTO v_location_id
    FROM public.inventory_locations il
   WHERE il.id=p_location_id AND il.business_id=p_business_id
     AND il.branch_id=p_branch_id AND il.is_active IS TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected inventory location must be active and belong to this business and branch.'
      USING ERRCODE='23503';
  END IF;
  IF v_medication_name IS NULL OR v_batch_number IS NULL OR p_expiry_date IS NULL THEN
    RAISE EXCEPTION 'Medication, batch number and expiry date are required.' USING ERRCODE='22023';
  END IF;
  IF p_expiry_date<=CURRENT_DATE THEN
    RAISE EXCEPTION 'This batch has already expired and cannot be received.' USING ERRCODE='22023';
  END IF;
  IF v_quantity<=0 OR v_unit_cost<0 THEN
    RAISE EXCEPTION 'Received quantity must be positive and unit cost cannot be negative.' USING ERRCODE='22023';
  END IF;
  IF v_product_id IS NULL THEN
    RAISE EXCEPTION 'Select an explicit same-business medication product; name matching is not supported.'
      USING ERRCODE='22023';
  END IF;
  SELECT p.id INTO v_product_id
    FROM public.products p
   WHERE p.id=v_product_id AND p.business_id=p_business_id
     AND p.deleted_at IS NULL AND p.is_active IS TRUE
     AND p.healthcare_item_type='drug';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected medication product must be an active drug catalogue item in this business.'
      USING ERRCODE='23503';
  END IF;

  INSERT INTO public.medication_batches (
    business_id,branch_id,location_id,product_id,medication_name,batch_number,
    quantity_received,quantity_on_hand,unit_cost,expiry_date,received_date,
    supplier_name,storage_location,notes,created_by
  ) VALUES (
    p_business_id,p_branch_id,v_location_id,v_product_id,v_medication_name,v_batch_number,
    v_quantity,v_quantity,round(v_unit_cost,2),p_expiry_date,v_received_date,
    NULLIF(btrim(COALESCE(p_supplier_name,'')),''),
    NULLIF(btrim(COALESCE(p_storage_location,'')),''),
    NULLIF(btrim(COALESCE(p_notes,'')),''),v_actor
  ) RETURNING * INTO v_batch;

  INSERT INTO public.stock_movements (
    business_id,product_id,location_id,movement_type,movement_date,quantity,unit_cost,
    reference,notes,source_type,source_id,created_by
  ) VALUES (
    p_business_id,v_product_id,v_location_id,'purchase',v_received_date,v_quantity,
    round(v_unit_cost,2),'BATCH-'||v_batch_number,
    'Medication batch received: '||v_medication_name,'medication_batch',v_batch.id,v_actor
  );

  v_total_cost:=round(v_quantity*v_unit_cost,2);
  IF v_total_cost>0 THEN
    SELECT p.inventory_account_id,p.department_id
      INTO v_inventory_account_id,v_department_id
      FROM public.products p
     WHERE p.id=v_product_id AND p.business_id=p_business_id;
    IF v_inventory_account_id IS NULL THEN
      SELECT a.id INTO v_inventory_account_id FROM public.accounts a
       WHERE a.business_id=p_business_id AND a.code='1141' AND a.is_active IS TRUE
         AND a.is_group IS FALSE AND a.deleted_at IS NULL LIMIT 1;
    END IF;
    SELECT a.id INTO v_grni_account_id FROM public.accounts a
     WHERE a.business_id=p_business_id AND a.code='2114' AND a.is_active IS TRUE
       AND a.is_group IS FALSE AND a.deleted_at IS NULL LIMIT 1;
    IF v_inventory_account_id IS NULL OR v_grni_account_id IS NULL THEN
      RAISE EXCEPTION 'A costed medication receipt requires active inventory (product account or 1141) and GRNI (2114) posting accounts.'
        USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id=v_inventory_account_id
         AND a.business_id=p_business_id AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id=v_grni_account_id
         AND a.business_id=p_business_id AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Medication receipt accounts must be active posting accounts in this business.' USING ERRCODE='23514';
    END IF;
    SELECT COALESCE(NULLIF(b.base_currency,''),'MWK') INTO v_currency
      FROM public.businesses b WHERE b.id=p_business_id;
    v_journal_entry_id:=public._ledgr_post_entry_keyed(
      p_business_id,'med_batch:'||v_batch.id::text||':receipt',v_received_date,
      'Pharmacy stock receipt: '||v_medication_name||' ('||v_batch_number||')',
      'medication_batch',v_batch.id::text,COALESCE(v_currency,'MWK'),1,p_branch_id,
      v_department_id,jsonb_build_array(
        jsonb_build_object('account_id',v_inventory_account_id,
          'description','Pharmacy inventory received ('||v_batch_number||')','is_debit',true,
          'amount',v_total_cost,'amount_base',v_total_cost,'branch_id',p_branch_id,
          'department_id',v_department_id),
        jsonb_build_object('account_id',v_grni_account_id,
          'description','GRNI — '||v_medication_name||' ('||v_batch_number||')','is_debit',false,
          'amount',v_total_cost,'amount_base',v_total_cost,'branch_id',p_branch_id,
          'department_id',v_department_id)
      ));
    IF v_journal_entry_id IS NULL THEN
      RAISE EXCEPTION 'Costed medication receipt did not create its GRNI journal.' USING ERRCODE='23514';
    END IF;
    UPDATE public.medication_batches SET journal_entry_id=v_journal_entry_id,updated_at=now()
     WHERE id=v_batch.id AND business_id=p_business_id RETURNING * INTO v_batch;
  END IF;
  RETURN to_jsonb(v_batch);
END;
$function$;
REVOKE ALL ON FUNCTION public.receive_medication_batch(
  uuid,text,text,numeric,date,uuid,uuid,numeric,date,text,text,text,uuid
) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.receive_medication_batch(
  uuid,text,text,numeric,date,uuid,uuid,numeric,date,text,text,text,uuid
) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.healthcare_medication_batch_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_location_branch uuid;
  v_product_inventory_account uuid;
  v_fallback_inventory uuid;
  v_grni uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    IF current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Medication batches and their stock history are retained and cannot be deleted.' USING ERRCODE='42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' AND current_user IN ('anon','authenticated','service_role') THEN
    RAISE EXCEPTION 'Medication batches are created only through authorized pharmacy receipt commands.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND current_user IN ('anon','authenticated','service_role') THEN
    RAISE EXCEPTION 'Medication batch quantities change only through authorized pharmacy commands.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW.business_id IS DISTINCT FROM OLD.business_id
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR (OLD.location_id IS NOT NULL AND NEW.location_id IS DISTINCT FROM OLD.location_id)
  ) THEN
    RAISE EXCEPTION 'Medication batch identity, tenant, branch and assigned store location are immutable.' USING ERRCODE='42501';
  END IF;

  -- The one allowed NULL -> location transition is marked only by the
  -- SECURITY DEFINER reconciliation command below. Every unrelated UPDATE
  -- leaves an old NULL untouched; no branch default is evidence of lot custody.
  IF TG_OP='UPDATE' AND OLD.location_id IS NULL AND NEW.location_id IS NOT NULL
     AND current_setting('ledgr.healthcare_batch_location_reconcile', true)
         IS DISTINCT FROM OLD.id::text THEN
    RAISE EXCEPTION 'A legacy batch location can be assigned only by explicit pharmacy reconciliation.'
      USING ERRCODE='42501';
  END IF;

  IF TG_OP='INSERT' AND NEW.branch_id IS NOT NULL AND NEW.location_id IS NULL THEN
    RAISE EXCEPTION 'An explicit active inventory location is required for a new medication batch.'
      USING ERRCODE='23503';
  END IF;
  IF NEW.branch_id IS NULL AND NEW.location_id IS NOT NULL THEN
    RAISE EXCEPTION 'A branchless legacy medication batch cannot be assigned a branch store.'
      USING ERRCODE='23514';
  END IF;

  IF NEW.location_id IS NOT NULL THEN
    SELECT il.branch_id INTO v_location_branch
      FROM public.inventory_locations il
     WHERE il.id=NEW.location_id
       AND il.business_id=NEW.business_id
       AND il.is_active IS TRUE;
    IF NOT FOUND OR v_location_branch IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Medication batch location must be active and match its healthcare branch.' USING ERRCODE='23503';
    END IF;
  END IF;

  -- A costed receipt with a linked product must be journalable before the
  -- batch/stock movement is created. This turns missing accounts into rollback,
  -- not a silently unposted inventory asset.
  IF TG_OP='INSERT' AND NEW.product_id IS NOT NULL
     AND round(COALESCE(NEW.quantity_received,0)*COALESCE(NEW.unit_cost,0),2)>0 THEN
    SELECT p.inventory_account_id INTO v_product_inventory_account
      FROM public.products p WHERE p.id=NEW.product_id AND p.business_id=NEW.business_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Medication product is not part of this business.' USING ERRCODE='23503'; END IF;
    IF v_product_inventory_account IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.accounts a WHERE a.id=v_product_inventory_account AND a.business_id=NEW.business_id
        AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'The linked medication inventory account is not an active posting account.' USING ERRCODE='23514';
    END IF;
    IF v_product_inventory_account IS NULL THEN
      SELECT a.id INTO v_fallback_inventory FROM public.accounts a
       WHERE a.business_id=NEW.business_id AND a.code='1141' AND a.is_active IS TRUE
         AND a.is_group IS FALSE AND a.deleted_at IS NULL LIMIT 1;
      IF v_fallback_inventory IS NULL THEN
        RAISE EXCEPTION 'A costed medication receipt requires an active inventory account (1141).'
          USING ERRCODE='23514';
      END IF;
    END IF;
    SELECT a.id INTO v_grni FROM public.accounts a
     WHERE a.business_id=NEW.business_id AND a.code='2114' AND a.is_active IS TRUE
       AND a.is_group IS FALSE AND a.deleted_at IS NULL LIMIT 1;
    IF v_grni IS NULL THEN
      RAISE EXCEPTION 'A costed medication receipt requires an active GRNI account (2114).'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_medication_batch_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_medication_batch_guard ON public.medication_batches;
CREATE TRIGGER trg_healthcare_medication_batch_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.medication_batches
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_medication_batch_guard();

-- One explicit, attributed, idempotent reconciliation per client key. Mapping
-- a NULL lot location is not inferred from a default; the caller must supply a
-- location whose business and branch exactly match the batch.
CREATE TABLE IF NOT EXISTS public.healthcare_medication_batch_location_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES public.medication_batches(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES public.branches(id) ON DELETE RESTRICT,
  prior_location_id uuid REFERENCES public.inventory_locations(id) ON DELETE RESTRICT,
  assigned_location_id uuid NOT NULL REFERENCES public.inventory_locations(id) ON DELETE RESTRICT,
  client_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{32}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 8),
  result jsonb NOT NULL,
  reconciled_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, client_key)
);
ALTER TABLE public.healthcare_medication_batch_location_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_medication_batch_location_reconciliations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_medication_batch_location_reconciliations
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reconcile_legacy_medication_batch_location(
  p_business_id uuid,
  p_batch_id uuid,
  p_location_id uuid,
  p_reason text,
  p_client_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_batch public.medication_batches%ROWTYPE;
  v_existing public.healthcare_medication_batch_location_reconciliations%ROWTYPE;
  v_location_branch uuid;
  v_reason text := NULLIF(btrim(COALESCE(p_reason,'')), '');
  v_hash text;
  v_result jsonb;
  v_rows integer;
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL OR p_batch_id IS NULL
     OR p_location_id IS NULL OR p_client_key IS NULL OR v_reason IS NULL
     OR length(v_reason) < 8 THEN
    RAISE EXCEPTION 'Business, legacy batch, location, reason and reconciliation key are required.'
      USING ERRCODE='22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'pharmacy_write') THEN
    RAISE EXCEPTION 'Not authorized to reconcile pharmacy stock.' USING ERRCODE='42501';
  END IF;

  v_hash := md5(jsonb_build_object('business_id',p_business_id,'batch_id',p_batch_id,
    'location_id',p_location_id,'reason',v_reason)::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_business_id::text||'|healthcare_batch_location_reconcile|'||p_client_key::text,0));
  SELECT * INTO v_existing
    FROM public.healthcare_medication_batch_location_reconciliations
   WHERE business_id=p_business_id AND client_key=p_client_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'This reconciliation key was already used with different input.' USING ERRCODE='22023';
    END IF;
    IF NOT public.can_access_healthcare_branch(p_business_id,v_existing.branch_id) THEN
      RAISE EXCEPTION 'Not authorized for this medication batch branch.' USING ERRCODE='42501';
    END IF;
    RETURN jsonb_set(v_existing.result,'{idempotent}','true'::jsonb,true);
  END IF;

  SELECT * INTO v_batch FROM public.medication_batches
   WHERE id=p_batch_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Medication batch not found.' USING ERRCODE='P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id,v_batch.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this medication batch branch.' USING ERRCODE='42501';
  END IF;
  IF v_batch.location_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only an unreconciled legacy batch with a NULL location can be assigned.' USING ERRCODE='23514';
  END IF;
  IF v_batch.branch_id IS NULL THEN
    RAISE EXCEPTION 'A branchless legacy medication batch needs a separately approved branch mapping before a store location can be reconciled.'
      USING ERRCODE='23514';
  END IF;

  SELECT il.branch_id INTO v_location_branch
    FROM public.inventory_locations il
   WHERE il.id=p_location_id AND il.business_id=p_business_id AND il.is_active IS TRUE;
  IF NOT FOUND OR v_location_branch IS DISTINCT FROM v_batch.branch_id THEN
    RAISE EXCEPTION 'Reconciliation location must be active and match the batch business and branch.'
      USING ERRCODE='23503';
  END IF;

  PERFORM set_config('ledgr.healthcare_batch_location_reconcile',v_batch.id::text,true);
  UPDATE public.medication_batches
     SET location_id=p_location_id, updated_at=now()
   WHERE id=v_batch.id AND business_id=p_business_id AND location_id IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('ledgr.healthcare_batch_location_reconcile','',true);
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Medication batch location changed during reconciliation; refresh and retry.' USING ERRCODE='40001';
  END IF;

  v_result := jsonb_build_object('batch_id',v_batch.id,'business_id',p_business_id,
    'branch_id',v_batch.branch_id,'prior_location_id',NULL,'location_id',p_location_id,
    'reason',v_reason,'idempotent',false);
  INSERT INTO public.healthcare_medication_batch_location_reconciliations(
    business_id,batch_id,branch_id,prior_location_id,assigned_location_id,
    client_key,request_hash,reason,result,reconciled_by
  ) VALUES (p_business_id,v_batch.id,v_batch.branch_id,NULL,p_location_id,
    p_client_key,v_hash,v_reason,v_result,v_actor);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.reconcile_legacy_medication_batch_location(uuid,uuid,uuid,text,uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_legacy_medication_batch_location(uuid,uuid,uuid,text,uuid)
  TO authenticated;

-- Dispense requests are keyed by an explicit client UUID so network retries
-- return the original atomic result instead of repeating a partial dispense.
CREATE TABLE IF NOT EXISTS public.healthcare_dispense_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  client_key uuid NOT NULL,
  prescription_item_id uuid NOT NULL REFERENCES public.prescription_items(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES public.medication_batches(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES public.branches(id) ON DELETE RESTRICT,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{32}$'),
  result jsonb NOT NULL,
  requested_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, client_key)
);
ALTER TABLE public.healthcare_dispense_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_dispense_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_dispense_requests FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.healthcare_dispense_requests IS
  'Idempotency ledger for atomic prescription dispenses. Rows are written in the same transaction as batch, stock, dispensation, prescription and journal updates.';

-- Replace dispense_prescription_item with the same atomic command, but bind
-- the stock subledger movement to the batch's reconciled location, require a
-- stable client retry key, and fail closed if costed COGS cannot be posted.
DROP FUNCTION IF EXISTS public.dispense_prescription_item(uuid, uuid, uuid, numeric, text);
CREATE OR REPLACE FUNCTION public.dispense_prescription_item(
  p_business_id          uuid,
  p_prescription_item_id uuid,
  p_batch_id             uuid,
  p_quantity             numeric,
  p_client_key           uuid,
  p_notes                text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_quantity             numeric(14, 2) := round(COALESCE(p_quantity, 0), 2);
  v_item                 record;
  v_batch                record;
  v_existing_request     public.healthcare_dispense_requests%ROWTYPE;
  v_request_hash         text;
  v_result               jsonb;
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
  v_journal_rows         integer;
  v_movement_date        date := now()::date;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to dispense medication.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_prescription_item_id IS NULL OR p_batch_id IS NULL OR p_client_key IS NULL THEN
    RAISE EXCEPTION 'Business, prescription item, batch and idempotency key are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'pharmacy_write') THEN
    RAISE EXCEPTION 'You do not have access to dispense for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_quantity <= 0 THEN
    RAISE EXCEPTION 'Dispensing quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  v_request_hash := md5(jsonb_build_object(
    'business_id',p_business_id,
    'prescription_item_id',p_prescription_item_id,
    'batch_id',p_batch_id,
    'quantity',v_quantity,
    'notes',NULLIF(btrim(COALESCE(p_notes,'')),'')
  )::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_business_id::text||'|healthcare_dispense|'||p_client_key::text,0));
  SELECT * INTO v_existing_request
    FROM public.healthcare_dispense_requests
   WHERE business_id=p_business_id AND client_key=p_client_key
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing_request.request_hash IS DISTINCT FROM v_request_hash THEN
      RAISE EXCEPTION 'This dispense key was already used with different input.' USING ERRCODE='22023';
    END IF;
    IF NOT public.can_access_healthcare_branch(p_business_id,v_existing_request.branch_id) THEN
      RAISE EXCEPTION 'You do not have access to dispense for the original pharmacy branch.' USING ERRCODE='42501';
    END IF;
    RETURN jsonb_set(v_existing_request.result,'{idempotent}','true'::jsonb,true);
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
         batch.location_id,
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

  IF v_batch.product_id IS NOT NULL AND v_item.product_id IS NOT NULL
     AND v_batch.product_id IS DISTINCT FROM v_item.product_id THEN
    RAISE EXCEPTION 'Medication batch product does not match the product linked to this prescription item.'
      USING ERRCODE='23514';
  END IF;
  -- Product identity must come from an explicit catalogue link on either the
  -- batch or the prescription item. Names are not lookup keys, and a dispense
  -- never writes a newly inferred product id back to either source row.
  v_product_id := COALESCE(v_batch.product_id, v_item.product_id);
  IF v_product_id IS NULL THEN
    RAISE EXCEPTION 'A linked inventory product is required to dispense this medication.'
      USING ERRCODE='P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id=v_product_id AND p.business_id=p_business_id
       AND p.deleted_at IS NULL AND p.is_active IS TRUE
       AND p.healthcare_item_type='drug'
  ) THEN
    RAISE EXCEPTION 'The linked medication product is not active and available in this business drug catalogue.'
      USING ERRCODE='23503';
  END IF;

  v_remaining := round(v_batch.quantity_on_hand - v_quantity, 2);
  v_unit_cost := round(COALESCE(v_batch.unit_cost, 0), 2);
  IF v_unit_cost = 0 THEN
    SELECT round(COALESCE(p.purchase_price, p.cost_price, 0), 2)
      INTO v_unit_cost
      FROM public.products AS p
     WHERE p.id = v_product_id
       AND p.business_id = p_business_id
       AND p.deleted_at IS NULL;
    v_unit_cost := COALESCE(v_unit_cost, 0);
  END IF;
  v_cogs_amount := round(v_quantity * v_unit_cost, 2);

  IF v_batch.location_id IS NULL THEN
    RAISE EXCEPTION 'This legacy medication batch has no reconciled stock location; reconcile it before dispensing.'
      USING ERRCODE = '23514';
  END IF;
  SELECT il.id
    INTO v_location_id
    FROM public.inventory_locations AS il
   WHERE il.id = v_batch.location_id
     AND il.business_id = p_business_id
     AND il.branch_id IS NOT DISTINCT FROM v_effective_branch_id
     AND il.is_active IS TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The medication batch location is inactive or does not match the target pharmacy branch.'
      USING ERRCODE = '23514';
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

    IF v_inventory_account_id IS NULL THEN
      RAISE EXCEPTION 'A costed medication dispense requires an active inventory account (product account or 1141).'
        USING ERRCODE = '23514';
    END IF;
    IF v_cogs_account_id IS NULL THEN
      RAISE EXCEPTION 'A costed medication dispense requires an active COGS account (product account or 5100).'
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.accounts a
       WHERE a.id=v_inventory_account_id AND a.business_id=p_business_id
         AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'The configured medication inventory account is not an active posting account.'
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.accounts a
       WHERE a.id=v_cogs_account_id AND a.business_id=p_business_id
         AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'The configured medication COGS account is not an active posting account.'
        USING ERRCODE = '23514';
    END IF;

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
    IF v_journal_entry_id IS NULL THEN
      RAISE EXCEPTION 'Costed medication dispense did not return its COGS journal entry.'
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.dispensation_records
       SET journal_entry_id = v_journal_entry_id
     WHERE id = v_dispensation_id
       AND business_id = p_business_id;
    GET DIAGNOSTICS v_journal_rows = ROW_COUNT;
    IF v_journal_rows <> 1 THEN
      RAISE EXCEPTION 'Unable to link the COGS journal to the dispensation.'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.prescription_items
     SET quantity_dispensed = round(quantity_dispensed + v_quantity, 2),
         is_dispensed = (quantity_dispensed + v_quantity >= quantity),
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

  v_result := jsonb_build_object(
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
    'branchId', v_effective_branch_id,
    'idempotent', false
  );
  INSERT INTO public.healthcare_dispense_requests(
    business_id,client_key,prescription_item_id,batch_id,branch_id,
    request_hash,result,requested_by
  ) VALUES (
    p_business_id,p_client_key,v_item.id,v_batch.id,v_effective_branch_id,
    v_request_hash,v_result,v_actor
  );
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.dispense_prescription_item(uuid, uuid, uuid, numeric, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispense_prescription_item(uuid, uuid, uuid, numeric, uuid, text)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
