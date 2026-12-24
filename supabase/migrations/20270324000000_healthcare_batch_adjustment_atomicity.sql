-- Persist each medication batch's stock location and make adjustments an
-- idempotent command. Generic stock movement retries compare complete payloads.

BEGIN;

ALTER TABLE public.medication_batches
  ADD COLUMN IF NOT EXISTS location_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname='medication_batches_location_id_fkey'
       AND conrelid='public.medication_batches'::regclass
  ) THEN
    ALTER TABLE public.medication_batches
      ADD CONSTRAINT medication_batches_location_id_fkey
      FOREIGN KEY (location_id) REFERENCES public.inventory_locations(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Do not infer historical medication-batch locations from a branch default.
-- A default store is not proof of where an existing lot was physically held.
-- Leave legacy rows unchanged; a reviewed DBA preflight may assign a location
-- once to a NULL legacy value after physical reconciliation.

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

  IF TG_OP='INSERT' AND NEW.branch_id IS NOT NULL AND NEW.location_id IS NULL THEN
    RAISE EXCEPTION 'An explicit active inventory location is required for a new medication batch.' USING ERRCODE='23503';
  END IF;
  IF NEW.branch_id IS NULL AND NEW.location_id IS NOT NULL THEN
    RAISE EXCEPTION 'A branchless legacy medication batch cannot be assigned a branch store.' USING ERRCODE='23514';
  END IF;
  IF NEW.location_id IS NOT NULL THEN
    SELECT il.branch_id INTO v_location_branch FROM public.inventory_locations il
     WHERE il.id=NEW.location_id AND il.business_id=NEW.business_id AND il.is_active IS TRUE;
    IF NOT FOUND OR v_location_branch IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Medication batch location must be active and belong to its healthcare branch.' USING ERRCODE='23503';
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

-- Medication stock is read by branch; all changes use receive/dispense/adjust
-- commands rather than table-level FOR ALL writes.
DROP POLICY IF EXISTS medication_batches_write ON public.medication_batches;
DROP POLICY IF EXISTS "medication_batches_write" ON public.medication_batches;
DROP POLICY IF EXISTS medication_batches_select ON public.medication_batches;
DROP POLICY IF EXISTS "medication_batches_select" ON public.medication_batches;
CREATE POLICY medication_batches_select ON public.medication_batches
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id,'pharmacy_read')
         AND public.can_access_healthcare_branch(business_id,branch_id));

CREATE TABLE IF NOT EXISTS public.healthcare_medication_batch_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES public.medication_batches(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES public.inventory_locations(id) ON DELETE RESTRICT,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  client_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{32}$'),
  delta_quantity numeric(14,2) NOT NULL CHECK (delta_quantity <> 0),
  quantity_before numeric(14,2) NOT NULL CHECK (quantity_before >= 0),
  quantity_after numeric(14,2) NOT NULL CHECK (quantity_after >= 0),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  movement_date date NOT NULL,
  movement_ids uuid[] NOT NULL DEFAULT '{}',
  journal_entry_id uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  result jsonb NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, client_key),
  CHECK (round(quantity_before + delta_quantity,2) = quantity_after)
);
ALTER TABLE public.healthcare_medication_batch_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_medication_batch_adjustments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_medication_batch_adjustments FROM PUBLIC, anon, authenticated;

-- Preserve the old stock writer as a private implementation. The public RPC
-- wrapper serializes a key and validates the whole request before replay.
DO $$
BEGIN
  IF to_regprocedure('public.record_inventory_journal_movement(jsonb)') IS NOT NULL
     AND to_regprocedure('public._record_inventory_journal_movement_v1(jsonb)') IS NULL THEN
    EXECUTE 'ALTER FUNCTION public.record_inventory_journal_movement(jsonb) RENAME TO _record_inventory_journal_movement_v1';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public._record_inventory_journal_movement_v1(jsonb) FROM PUBLIC, anon, authenticated;
-- The historical migration comment says caller unit_cost remains on the
-- movement row; the implementation actually stores v_gl_cost. This is
-- intentional: the stock ledger and inventory GL must use the same valuation
-- cost (especially on outflows), so correct the live function comment here.
COMMENT ON FUNCTION public._record_inventory_journal_movement_v1(jsonb) IS
  'Private atomic inventory movement writer. stock_movements.unit_cost stores the selected valuation cost (v_gl_cost), and the journal uses that same amount so the stock subledger and inventory asset remain aligned.';

CREATE TABLE IF NOT EXISTS public.inventory_movement_requests (
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  source_type text NOT NULL CHECK (source_type IN ('stock_receipt','stock_adjustment')),
  client_key uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{32}$'),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, source_type, client_key)
);
ALTER TABLE public.inventory_movement_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movement_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_movement_requests FROM PUBLIC, anon, authenticated;

-- One private idempotency implementation serves generic stock movement and
-- the locked medication-batch command. The generic public RPC cannot mutate a
-- drug product's stock without its corresponding lot ledger; only the private
-- caller that names and validates a batch may do so.
CREATE OR REPLACE FUNCTION public._hc_record_inventory_journal_movement_request(
  p_payload jsonb,
  p_healthcare_batch_id uuid DEFAULT NULL,
  p_expected_batch_delta numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business uuid := NULLIF(p_payload->>'business_id','')::uuid;
  v_key uuid := NULLIF(btrim(COALESCE(p_payload->>'client_key','')),'')::uuid;
  v_kind text := p_payload->>'kind';
  v_location uuid := NULLIF(p_payload->>'location_id','')::uuid;
  v_source text;
  v_hash text;
  v_existing public.inventory_movement_requests%ROWTYPE;
  v_result jsonb;
  v_batch public.medication_batches%ROWTYPE;
  v_line jsonb;
  v_line_quantity numeric;
  v_movement_type text;
BEGIN
  IF auth.uid() IS NULL AND COALESCE(auth.role(),'') <> 'service_role' THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE='42501';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' OR v_business IS NULL OR v_key IS NULL
     OR v_kind IS NULL OR v_kind NOT IN ('receipt','adjustment') OR v_location IS NULL
     OR p_payload->'lines' IS NULL OR jsonb_typeof(p_payload->'lines')<>'array'
     OR jsonb_array_length(p_payload->'lines')=0 THEN
    RAISE EXCEPTION 'Malformed inventory movement payload.' USING ERRCODE='22023';
  END IF;

  IF p_healthcare_batch_id IS NULL THEN
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(p_payload->'lines') line
        JOIN public.products p
          ON p.id::text=NULLIF(line->>'product_id','')
         AND p.business_id=v_business
       WHERE p.healthcare_item_type='drug'
    ) THEN
      RAISE EXCEPTION 'Medication stock movements must use the authorized batch receipt, dispense, or adjustment command.'
        USING ERRCODE='42501';
    END IF;
  ELSE
    IF v_kind<>'adjustment' OR p_expected_batch_delta IS NULL OR p_expected_batch_delta=0
       OR jsonb_array_length(p_payload->'lines')<>1 THEN
      RAISE EXCEPTION 'A medication batch adjustment requires one validated stock movement line.' USING ERRCODE='42501';
    END IF;
    SELECT * INTO v_batch FROM public.medication_batches
     WHERE id=p_healthcare_batch_id AND business_id=v_business;
    IF NOT FOUND OR v_batch.product_id IS NULL OR v_batch.location_id IS DISTINCT FROM v_location
       OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id=v_batch.product_id
            AND p.business_id=v_business AND p.healthcare_item_type='drug') THEN
      RAISE EXCEPTION 'The stock movement does not match a linked healthcare medication batch.' USING ERRCODE='42501';
    END IF;
    SELECT value INTO v_line FROM jsonb_array_elements(p_payload->'lines') value;
    v_line_quantity := NULLIF(v_line->>'quantity','')::numeric;
    v_movement_type := CASE WHEN p_expected_batch_delta>0 THEN 'adjustment_in' ELSE 'adjustment_out' END;
    IF v_line->>'product_id' IS DISTINCT FROM v_batch.product_id::text
       OR v_line_quantity IS DISTINCT FROM abs(p_expected_batch_delta)
       OR p_payload->>'movement_type' IS DISTINCT FROM v_movement_type THEN
      RAISE EXCEPTION 'The stock movement quantity, product, or direction does not match the medication batch adjustment.'
        USING ERRCODE='42501';
    END IF;
  END IF;

  v_source := CASE WHEN v_kind='receipt' THEN 'stock_receipt' ELSE 'stock_adjustment' END;
  v_hash := md5(p_payload::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_business::text||'|'||v_source||'|'||v_key::text,0));
  SELECT * INTO v_existing FROM public.inventory_movement_requests
   WHERE business_id=v_business AND source_type=v_source AND client_key=v_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.payload_hash<>v_hash THEN
      RAISE EXCEPTION 'client_key % was already used for a different stock movement payload.',v_key USING ERRCODE='22023';
    END IF;
    IF v_existing.result IS NULL THEN
      RAISE EXCEPTION 'Stock movement request is incomplete and cannot be replayed.' USING ERRCODE='40001';
    END IF;
    RETURN jsonb_set(v_existing.result,'{idempotent}','true'::jsonb,true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.stock_movements sm
      WHERE sm.business_id=v_business AND sm.source_type=v_source AND sm.source_id::text=v_key::text) THEN
    RAISE EXCEPTION 'This stock movement key predates payload fingerprints; use a new client key.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.inventory_movement_requests(business_id,source_type,client_key,payload_hash)
  VALUES(v_business,v_source,v_key,v_hash);
  v_result := public._record_inventory_journal_movement_v1(p_payload);
  UPDATE public.inventory_movement_requests SET result=v_result
   WHERE business_id=v_business AND source_type=v_source AND client_key=v_key;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._hc_record_inventory_journal_movement_request(jsonb,uuid,numeric)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_inventory_journal_movement(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  RETURN public._hc_record_inventory_journal_movement_request(p_payload,NULL,NULL);
END;
$function$;
REVOKE ALL ON FUNCTION public.record_inventory_journal_movement(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_inventory_journal_movement(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.adjust_medication_batch_stock(
  p_business_id uuid,
  p_batch_id uuid,
  p_delta_quantity numeric,
  p_reason text,
  p_movement_date date,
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
  v_existing public.healthcare_medication_batch_adjustments%ROWTYPE;
  v_delta numeric(14,2) := round(COALESCE(p_delta_quantity,0),2);
  v_reason text := NULLIF(btrim(COALESCE(p_reason,'')),'');
  v_date date := COALESCE(p_movement_date,CURRENT_DATE);
  v_next numeric(14,2);
  v_hash text;
  v_payload jsonb;
  v_movement jsonb;
  v_audit public.healthcare_medication_batch_adjustments%ROWTYPE;
  v_adjustment_id uuid := gen_random_uuid();
  v_updated jsonb;
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL OR p_batch_id IS NULL OR p_client_key IS NULL
     OR p_delta_quantity IS NULL OR p_delta_quantity::text IN ('NaN','Infinity','-Infinity')
     OR v_delta=0 OR v_reason IS NULL THEN
    RAISE EXCEPTION 'Business, batch, non-zero adjustment, reason and client key are required.' USING ERRCODE='22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'pharmacy_write') THEN
    RAISE EXCEPTION 'Not authorized to adjust pharmacy stock.' USING ERRCODE='42501';
  END IF;

  v_payload := jsonb_build_object('business_id',p_business_id,'batch_id',p_batch_id,
    'delta_quantity',v_delta,'reason',v_reason,'movement_date',v_date);
  v_hash := md5(v_payload::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_business_id::text||'|healthcare_batch_adjust|'||p_client_key::text,0));
  SELECT * INTO v_existing FROM public.healthcare_medication_batch_adjustments
   WHERE business_id=p_business_id AND client_key=p_client_key FOR UPDATE;
  IF FOUND THEN
    IF NOT public.can_access_healthcare_branch(p_business_id,v_existing.branch_id) THEN
      RAISE EXCEPTION 'Not authorized for this medication batch branch.' USING ERRCODE='42501';
    END IF;
    IF v_existing.request_hash<>v_hash THEN
      RAISE EXCEPTION 'This adjustment key was already used with different input.' USING ERRCODE='22023';
    END IF;
    RETURN jsonb_set(v_existing.result,'{idempotent}','true'::jsonb,true);
  END IF;

  SELECT * INTO v_batch FROM public.medication_batches
   WHERE id=p_batch_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Medication batch not found.' USING ERRCODE='P0002'; END IF;
  IF v_batch.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_batch.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this medication batch branch.' USING ERRCODE='42501';
  END IF;
  IF v_batch.location_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.inventory_locations il WHERE il.id=v_batch.location_id
      AND il.business_id=p_business_id AND il.branch_id=v_batch.branch_id AND il.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'This batch has no active stock location in its healthcare branch.' USING ERRCODE='23514';
  END IF;
  IF v_batch.product_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.products p WHERE p.id=v_batch.product_id AND p.business_id=p_business_id AND p.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'The linked batch product is not available in this business.' USING ERRCODE='23503';
  END IF;

  v_next := round(v_batch.quantity_on_hand+v_delta,2);
  IF v_next<0 THEN
    RAISE EXCEPTION 'Cannot reduce batch below zero (% currently on hand).',v_batch.quantity_on_hand USING ERRCODE='22023';
  END IF;
  UPDATE public.medication_batches SET quantity_on_hand=v_next,updated_at=now()
   WHERE id=v_batch.id AND business_id=p_business_id
   RETURNING to_jsonb(medication_batches.*) INTO v_updated;

  v_movement := jsonb_build_object('movement_ids','[]'::jsonb,'journal_entry_id',NULL,'idempotent',false);
  IF v_batch.product_id IS NOT NULL THEN
    v_movement := public._hc_record_inventory_journal_movement_request(
      jsonb_build_object(
        'business_id',p_business_id,'location_id',v_batch.location_id,'kind','adjustment',
        'client_key',p_client_key,'movement_date',v_date,
        'movement_type',CASE WHEN v_delta>0 THEN 'adjustment_in' ELSE 'adjustment_out' END,
        'reference','BATCH-'||v_batch.batch_number,'notes',v_reason,
        'lines',jsonb_build_array(jsonb_build_object('product_id',v_batch.product_id,
          'quantity',abs(v_delta),'unit_cost',COALESCE(v_batch.unit_cost,0)))
      ),
      v_batch.id,
      v_delta
    );
  END IF;

  INSERT INTO public.healthcare_medication_batch_adjustments(
    id,business_id,branch_id,batch_id,location_id,product_id,client_key,request_hash,
    delta_quantity,quantity_before,quantity_after,reason,movement_date,movement_ids,
    journal_entry_id,result,created_by
  ) VALUES (
    v_adjustment_id,p_business_id,v_batch.branch_id,v_batch.id,v_batch.location_id,v_batch.product_id,p_client_key,v_hash,
    v_delta,v_batch.quantity_on_hand,v_next,v_reason,v_date,
    COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_movement->'movement_ids','[]'::jsonb))::uuid),'{}'::uuid[]),
    NULLIF(v_movement->>'journal_entry_id','')::uuid,
    jsonb_build_object('batch',v_updated,'adjustment_id',v_adjustment_id,
      'batch_id',v_batch.id,'business_id',p_business_id,'branch_id',v_batch.branch_id,
      'location_id',v_batch.location_id,'product_id',v_batch.product_id,
      'delta_quantity',v_delta,'quantity_before',v_batch.quantity_on_hand,
      'quantity_after',v_next,
      'movement_ids',COALESCE(v_movement->'movement_ids','[]'::jsonb),
      'journal_entry_id',v_movement->'journal_entry_id','idempotent',false),
    v_actor
  ) RETURNING * INTO v_audit;

  RETURN v_audit.result;
END;
$function$;
REVOKE ALL ON FUNCTION public.adjust_medication_batch_stock(uuid,uuid,numeric,text,date,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_medication_batch_stock(uuid,uuid,numeric,text,date,uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
