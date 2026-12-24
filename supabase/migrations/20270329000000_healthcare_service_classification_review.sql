-- The applied 20270104 catalogue migration cannot be edited and this migration
-- deliberately does not reclassify any product. It provides a reviewable,
-- row-mapped, two-person-approved path for confirmed service corrections.
-- Candidate preflight (all rows remain untouched until an explicit mapping,
-- approval, and apply call):
--   SELECT p.id, p.business_id, b.operating_models, p.name, p.product_type,
--          p.healthcare_item_type, p.is_dispensable
--     FROM public.products p
--     JOIN public.businesses b ON b.id = p.business_id
--    WHERE p.product_type = 'service'
--    ORDER BY p.business_id, p.name, p.id;
-- Mixed-vertical rows are intentionally not inferred from operating_models;
-- each product must be mapped and approved independently.

BEGIN;

CREATE TABLE IF NOT EXISTS public.healthcare_service_classification_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  expected_healthcare_item_type text,
  target_healthcare_item_type text,
  rationale text NOT NULL CHECK (length(btrim(rationale)) >= 8),
  requested_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  approval_reference text,
  applied_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  applied_at timestamptz,
  result jsonb,
  CONSTRAINT healthcare_service_review_expected_type_check
    CHECK (expected_healthcare_item_type IS NULL OR expected_healthcare_item_type = 'service'),
  CONSTRAINT healthcare_service_review_target_type_check
    CHECK (target_healthcare_item_type IS NULL OR target_healthcare_item_type = 'service'),
  CONSTRAINT healthcare_service_review_change_check
    CHECK (expected_healthcare_item_type IS DISTINCT FROM target_healthcare_item_type),
  CONSTRAINT healthcare_service_review_approval_check
    CHECK (
      (approved_by IS NULL AND approved_at IS NULL AND approval_reference IS NULL)
      OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND length(btrim(approval_reference)) > 0)
    ),
  CONSTRAINT healthcare_service_review_application_check
    CHECK (
      (applied_by IS NULL AND applied_at IS NULL AND result IS NULL)
      OR (applied_by IS NOT NULL AND applied_at IS NOT NULL AND result IS NOT NULL AND approved_at IS NOT NULL)
    ),
  CONSTRAINT healthcare_service_review_product_business_fkey
    FOREIGN KEY (product_id, business_id)
    REFERENCES public.products (id, business_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS healthcare_service_review_one_pending_product
  ON public.healthcare_service_classification_reviews (business_id, product_id)
  WHERE applied_at IS NULL;
CREATE INDEX IF NOT EXISTS healthcare_service_review_queue_idx
  ON public.healthcare_service_classification_reviews (business_id, requested_at DESC);

ALTER TABLE public.healthcare_service_classification_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_service_classification_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_service_classification_reviews
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.healthcare_service_classification_reviews TO authenticated;

CREATE OR REPLACE FUNCTION public._healthcare_service_classification_reviewer(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active IS TRUE
       AND bu.role::text IN ('owner','admin')
  );
$function$;
REVOKE ALL ON FUNCTION public._healthcare_service_classification_reviewer(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._healthcare_service_classification_reviewer(uuid)
  TO authenticated;

DROP POLICY IF EXISTS healthcare_service_classification_reviews_read ON public.healthcare_service_classification_reviews;
CREATE POLICY healthcare_service_classification_reviews_read
  ON public.healthcare_service_classification_reviews
  FOR SELECT TO authenticated
  USING (public._healthcare_service_classification_reviewer(business_id));

-- Keep the existing catalogue command guard intact, but permit a NULL
-- healthcare_item_type transition only while an approved mapping is being
-- applied in this transaction. This is the sole path that can reverse the
-- 20270104 legacy service classification.
CREATE OR REPLACE FUNCTION public.healthcare_catalogue_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_review_id uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.healthcare_item_type IS NOT NULL THEN
      RAISE EXCEPTION 'Healthcare catalogue entries are deactivated through an authorized admin command.' USING ERRCODE='42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.healthcare_item_type IS NOT NULL AND current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Healthcare catalogue entries must be created through save_healthcare_catalogue_item.' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.healthcare_item_type IS NOT NULL OR NEW.healthcare_item_type IS NOT NULL THEN
    IF current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Healthcare catalogue entries must be changed through authorized catalogue commands.' USING ERRCODE='42501';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.business_id IS DISTINCT FROM OLD.business_id THEN
      RAISE EXCEPTION 'Healthcare catalogue item identity and business are immutable.' USING ERRCODE='42501';
    END IF;
    IF NEW.healthcare_item_type IS NULL THEN
      v_review_id := NULLIF(current_setting('ledgr.healthcare_service_classification_review',true),'')::uuid;
      IF v_review_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.healthcare_service_classification_reviews r
         WHERE r.id=v_review_id
           AND r.business_id=OLD.business_id
           AND r.product_id=OLD.id
           AND r.expected_healthcare_item_type IS NOT DISTINCT FROM OLD.healthcare_item_type
           AND r.target_healthcare_item_type IS NULL
           AND r.approved_at IS NOT NULL
           AND r.applied_at IS NULL
      ) THEN
        RAISE EXCEPTION 'Healthcare catalogue entries cannot be converted into generic products without an approved classification mapping.'
          USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_catalogue_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_catalogue_mutation_guard ON public.products;
CREATE TRIGGER trg_healthcare_catalogue_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_catalogue_mutation_guard();

CREATE OR REPLACE FUNCTION public.request_healthcare_service_classification_review(
  p_business_id uuid,
  p_product_id uuid,
  p_target_healthcare_item_type text,
  p_rationale text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_current_type text;
  v_product_type text;
  v_id uuid;
  v_rationale text := NULLIF(btrim(COALESCE(p_rationale,'')), '');
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL OR p_product_id IS NULL
     OR v_rationale IS NULL OR length(v_rationale) < 8
     OR (p_target_healthcare_item_type IS NOT NULL
         AND p_target_healthcare_item_type <> 'service') THEN
    RAISE EXCEPTION 'A service product, valid target classification and review rationale are required.'
      USING ERRCODE='22023';
  END IF;
  IF NOT public._healthcare_service_classification_reviewer(p_business_id) THEN
    RAISE EXCEPTION 'Only an active business owner or admin may request a service-classification review.'
      USING ERRCODE='42501';
  END IF;

  SELECT p.product_type, p.healthcare_item_type
    INTO v_product_type, v_current_type
    FROM public.products p
   WHERE p.id=p_product_id AND p.business_id=p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Service product not found for this business.' USING ERRCODE='P0002'; END IF;
  IF v_product_type IS DISTINCT FROM 'service' THEN
    RAISE EXCEPTION 'Only product_type=service rows may use this remediation.' USING ERRCODE='23514';
  END IF;
  IF v_current_type IS NOT NULL AND v_current_type <> 'service' THEN
    RAISE EXCEPTION 'Only NULL or healthcare service classifications may be reviewed here.' USING ERRCODE='23514';
  END IF;
  IF v_current_type IS NOT DISTINCT FROM p_target_healthcare_item_type THEN
    RAISE EXCEPTION 'The requested classification is already present; no remediation is needed.' USING ERRCODE='22023';
  END IF;
  IF p_target_healthcare_item_type='service' AND NOT EXISTS (
    SELECT 1 FROM public.businesses b
     WHERE b.id=p_business_id
       AND EXISTS (SELECT 1 FROM unnest(COALESCE(b.operating_models,ARRAY[]::text[])) m
                    WHERE upper(m)='HEALTHCARE')
  ) THEN
    RAISE EXCEPTION 'A healthcare service classification requires a HEALTHCARE operating model.'
      USING ERRCODE='23514';
  END IF;

  INSERT INTO public.healthcare_service_classification_reviews(
    business_id,product_id,expected_healthcare_item_type,target_healthcare_item_type,
    rationale,requested_by
  ) VALUES (
    p_business_id,p_product_id,v_current_type,p_target_healthcare_item_type,
    v_rationale,v_actor
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.request_healthcare_service_classification_review(uuid,uuid,text,text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_healthcare_service_classification_review(uuid,uuid,text,text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_healthcare_service_classification_review(
  p_review_id uuid,
  p_approval_reference text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_review public.healthcare_service_classification_reviews%ROWTYPE;
  v_product_type text;
  v_current_type text;
  v_reference text := NULLIF(btrim(COALESCE(p_approval_reference,'')), '');
BEGIN
  IF v_actor IS NULL OR p_review_id IS NULL OR v_reference IS NULL THEN
    RAISE EXCEPTION 'Review and approval reference are required.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_review
    FROM public.healthcare_service_classification_reviews
   WHERE id=p_review_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Classification review not found.' USING ERRCODE='P0002'; END IF;
  IF NOT public._healthcare_service_classification_reviewer(v_review.business_id) THEN
    RAISE EXCEPTION 'Only an active business owner or admin may approve a service-classification review.'
      USING ERRCODE='42501';
  END IF;
  IF v_actor = v_review.requested_by THEN
    RAISE EXCEPTION 'The requester cannot approve their own classification mapping.' USING ERRCODE='42501';
  END IF;
  IF v_review.applied_at IS NOT NULL THEN
    RAISE EXCEPTION 'An applied classification review cannot be approved again.' USING ERRCODE='55000';
  END IF;
  IF v_review.approved_at IS NOT NULL THEN
    IF v_review.approved_by=v_actor AND v_review.approval_reference=v_reference THEN
      RETURN jsonb_build_object('id',v_review.id,'approved',true,'idempotent',true);
    END IF;
    RAISE EXCEPTION 'This classification mapping has already been approved.' USING ERRCODE='55000';
  END IF;

  SELECT p.product_type,p.healthcare_item_type
    INTO v_product_type,v_current_type
    FROM public.products p
   WHERE p.id=v_review.product_id AND p.business_id=v_review.business_id FOR UPDATE;
  IF NOT FOUND OR v_product_type IS DISTINCT FROM 'service'
     OR v_current_type IS DISTINCT FROM v_review.expected_healthcare_item_type THEN
    RAISE EXCEPTION 'Product classification changed since this mapping was requested; create a new review.'
      USING ERRCODE='40001';
  END IF;
  IF v_review.target_healthcare_item_type='service' AND NOT EXISTS (
    SELECT 1 FROM public.businesses b
     WHERE b.id=v_review.business_id
       AND EXISTS (SELECT 1 FROM unnest(COALESCE(b.operating_models,ARRAY[]::text[])) m
                    WHERE upper(m)='HEALTHCARE')
  ) THEN
    RAISE EXCEPTION 'A healthcare service classification requires a HEALTHCARE operating model.'
      USING ERRCODE='23514';
  END IF;

  UPDATE public.healthcare_service_classification_reviews
     SET approved_by=v_actor, approved_at=now(), approval_reference=v_reference
   WHERE id=v_review.id AND approved_at IS NULL AND applied_at IS NULL;
  RETURN jsonb_build_object('id',v_review.id,'approved',true,'idempotent',false);
END;
$function$;
REVOKE ALL ON FUNCTION public.approve_healthcare_service_classification_review(uuid,text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_healthcare_service_classification_review(uuid,text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.apply_healthcare_service_classification_review(
  p_review_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_review public.healthcare_service_classification_reviews%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_result jsonb;
  v_rows integer;
BEGIN
  IF v_actor IS NULL OR p_review_id IS NULL THEN
    RAISE EXCEPTION 'An approved classification review is required.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_review
    FROM public.healthcare_service_classification_reviews
   WHERE id=p_review_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Classification review not found.' USING ERRCODE='P0002'; END IF;
  IF NOT public._healthcare_service_classification_reviewer(v_review.business_id) THEN
    RAISE EXCEPTION 'Only an active business owner or admin may apply a service-classification review.'
      USING ERRCODE='42501';
  END IF;
  IF v_review.applied_at IS NOT NULL THEN
    RETURN jsonb_set(COALESCE(v_review.result,'{}'::jsonb),'{idempotent}','true'::jsonb,true);
  END IF;
  IF v_review.approved_at IS NULL OR v_review.approved_by IS NULL
     OR NULLIF(btrim(v_review.approval_reference),'') IS NULL THEN
    RAISE EXCEPTION 'A second-person approval is required before applying this mapping.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_product FROM public.products p
   WHERE p.id=v_review.product_id AND p.business_id=v_review.business_id FOR UPDATE;
  IF NOT FOUND OR v_product.product_type IS DISTINCT FROM 'service'
     OR v_product.healthcare_item_type IS DISTINCT FROM v_review.expected_healthcare_item_type THEN
    RAISE EXCEPTION 'Product classification changed after approval; request a fresh mapping.' USING ERRCODE='40001';
  END IF;
  IF v_review.target_healthcare_item_type='service' AND NOT EXISTS (
    SELECT 1 FROM public.businesses b
     WHERE b.id=v_review.business_id
       AND EXISTS (SELECT 1 FROM unnest(COALESCE(b.operating_models,ARRAY[]::text[])) m
                    WHERE upper(m)='HEALTHCARE')
  ) THEN
    RAISE EXCEPTION 'A healthcare service classification requires a HEALTHCARE operating model.'
      USING ERRCODE='23514';
  END IF;

  PERFORM set_config('ledgr.healthcare_service_classification_review',v_review.id::text,true);
  UPDATE public.products
     SET healthcare_item_type=v_review.target_healthcare_item_type
   WHERE id=v_review.product_id AND business_id=v_review.business_id
     AND product_type='service'
     AND healthcare_item_type IS NOT DISTINCT FROM v_review.expected_healthcare_item_type;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  PERFORM set_config('ledgr.healthcare_service_classification_review','',true);
  IF v_rows<>1 THEN
    RAISE EXCEPTION 'Product classification changed during remediation; refresh and retry.' USING ERRCODE='40001';
  END IF;

  v_result := jsonb_build_object('id',v_review.id,'business_id',v_review.business_id,
    'product_id',v_review.product_id,'previous_healthcare_item_type',v_review.expected_healthcare_item_type,
    'healthcare_item_type',v_review.target_healthcare_item_type,
    'approved_by',v_review.approved_by,'approval_reference',v_review.approval_reference,
    'applied',true,'idempotent',false);
  UPDATE public.healthcare_service_classification_reviews
     SET applied_by=v_actor, applied_at=now(), result=v_result
   WHERE id=v_review.id AND applied_at IS NULL;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.apply_healthcare_service_classification_review(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_healthcare_service_classification_review(uuid)
  TO authenticated;

COMMENT ON TABLE public.healthcare_service_classification_reviews IS
  'Explicit service-product classification mappings. No rows are seeded by migration; every change requires a separate owner/admin requester and owner/admin approver, with per-product evidence and an apply audit.';

NOTIFY pgrst, 'reload schema';
COMMIT;
