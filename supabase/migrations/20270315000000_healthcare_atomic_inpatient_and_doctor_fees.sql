-- Atomic inpatient admission/ward creation and doctor-fee ledger postings.

CREATE OR REPLACE FUNCTION public.create_ward_and_beds(
  p_business_id uuid,
  p_branch_id uuid,
  p_name text,
  p_ward_type text,
  p_floor_number text,
  p_gender_restriction text,
  p_bed_count integer,
  p_daily_rate numeric,
  p_bed_prefix text,
  p_department_id uuid DEFAULT NULL,
  p_create_cost_centre boolean DEFAULT false,
  p_parent_department_id uuid DEFAULT NULL,
  p_cost_centre_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_ward public.hospital_wards%ROWTYPE;
  v_department_id uuid := p_department_id;
  v_bed_ids uuid[] := '{}';
  v_bed_id uuid;
  v_index integer;
  v_count integer := 0;
  v_prefix text := COALESCE(NULLIF(btrim(p_bed_prefix), ''), 'Bed');
  v_name text := NULLIF(btrim(p_name), '');
  v_code text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_branch_id IS NULL OR v_name IS NULL THEN
    RAISE EXCEPTION 'Business, branch and ward name are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'inpatient_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to create wards for this branch.' USING ERRCODE = '42501';
  END IF;
  IF p_bed_count IS NULL OR p_bed_count < 1 OR p_bed_count > 500
     OR p_daily_rate IS NULL OR p_daily_rate < 0 THEN
    RAISE EXCEPTION 'Bed count and daily rate are invalid.' USING ERRCODE = '22023';
  END IF;
  IF p_ward_type NOT IN ('general','semi_private','private','vip','icu','high_dependency','isolation','maternity','pediatric','surgical','emergency_observation')
     OR COALESCE(p_gender_restriction,'mixed') NOT IN ('male_only','female_only','mixed','pediatric') THEN
    RAISE EXCEPTION 'Ward type or gender restriction is invalid.' USING ERRCODE = '22023';
  END IF;

  IF v_department_id IS NOT NULL THEN
    PERFORM 1 FROM public.departments d
     WHERE d.id = v_department_id AND d.business_id = p_business_id AND d.branch_id = p_branch_id AND d.is_active
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ward department is not active in this branch.' USING ERRCODE = '23503'; END IF;
  ELSIF COALESCE(p_create_cost_centre,false) THEN
    v_code := upper(regexp_replace(v_name, '[^A-Za-z0-9]', '', 'g'));
    v_code := left(COALESCE(NULLIF(v_code,''),'WARD'),10);
    IF p_parent_department_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.departments parent
       WHERE parent.id=p_parent_department_id AND parent.business_id=p_business_id AND parent.branch_id=p_branch_id AND parent.is_active
    ) THEN RAISE EXCEPTION 'Parent department is not active in this branch.' USING ERRCODE='23503'; END IF;
    INSERT INTO public.departments (business_id, branch_id, name, code, cost_centre, centre_type, parent_department_id, is_active)
    VALUES (p_business_id, p_branch_id, v_name, v_code,
      COALESCE(NULLIF(upper(btrim(p_cost_centre_code)),''), v_code), 'ward', p_parent_department_id, true)
    RETURNING id INTO v_department_id;
  END IF;

  INSERT INTO public.hospital_wards (
    business_id, branch_id, name, ward_type, floor_number, gender_restriction,
    total_capacity, is_active, department_id
  ) VALUES (
    p_business_id, p_branch_id, v_name, p_ward_type,
    NULLIF(btrim(COALESCE(p_floor_number,'')),''), COALESCE(NULLIF(p_gender_restriction,''),'mixed'),
    p_bed_count, true, v_department_id
  ) RETURNING * INTO v_ward;

  FOR v_index IN 1..p_bed_count LOOP
    INSERT INTO public.hospital_beds (business_id, branch_id, ward_id, bed_number, daily_rate, hourly_rate, status, amenities)
    VALUES (p_business_id, p_branch_id, v_ward.id, v_prefix || ' ' || v_index, p_daily_rate, 0, 'available', '{}')
    RETURNING id INTO v_bed_id;
    v_bed_ids := array_append(v_bed_ids, v_bed_id);
    v_count := v_count + 1;
  END LOOP;
  IF v_count <> p_bed_count THEN RAISE EXCEPTION 'Not all ward beds were created.' USING ERRCODE = '40001'; END IF;
  RETURN to_jsonb(v_ward) || jsonb_build_object('bed_ids',to_jsonb(v_bed_ids));
END;
$function$;
REVOKE ALL ON FUNCTION public.create_ward_and_beds(uuid,uuid,text,text,text,text,integer,numeric,text,uuid,boolean,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_ward_and_beds(uuid,uuid,text,text,text,text,integer,numeric,text,uuid,boolean,uuid,text) TO authenticated, service_role;

-- Preserve the exact published signature/defaults from 20270118000000.
CREATE OR REPLACE FUNCTION public.admit_patient_to_bed(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_bed_id uuid,
  p_admitting_doctor_id uuid,
  p_attending_doctor_id uuid,
  p_admission_reason text,
  p_expected_discharge_date date DEFAULT NULL,
  p_admitted_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_admission_reason,'')), '');
  v_admitted_at timestamptz := COALESCE(p_admitted_at, now());
  v_bed record;
  v_visit public.patient_visits%ROWTYPE;
  v_admission_number text;
  v_admission_id uuid;
  v_allocation_id uuid;
  v_rows integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'You must be signed in to admit patients.' USING ERRCODE = '42501'; END IF;
  IF p_business_id IS NULL OR p_visit_id IS NULL OR p_bed_id IS NULL OR p_patient_id IS NULL THEN RAISE EXCEPTION 'Business, visit, patient and bed are required.' USING ERRCODE = '22023'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'inpatient_write') THEN RAISE EXCEPTION 'Not authorised to admit patients.' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Admission reason is required.' USING ERRCODE = '22023'; END IF;
  IF p_admitting_doctor_id IS NULL OR p_attending_doctor_id IS NULL THEN RAISE EXCEPTION 'Admitting and attending doctors are required.' USING ERRCODE = '22023'; END IF;
  IF p_visit_id IS NOT NULL THEN
    SELECT * INTO v_visit FROM public.patient_visits
     WHERE id = p_visit_id AND business_id = p_business_id AND patient_id = p_patient_id
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Linked patient visit not found.' USING ERRCODE = 'P0002'; END IF;
    IF v_visit.branch_id IS NULL THEN RAISE EXCEPTION 'The linked visit must have a branch.' USING ERRCODE = '23514'; END IF;
    IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN RAISE EXCEPTION 'Not authorised for the linked visit branch.' USING ERRCODE = '42501'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.patient_admissions pa WHERE pa.business_id=p_business_id AND pa.patient_id=p_patient_id AND pa.status='admitted') THEN
    RAISE EXCEPTION 'This patient already has an open inpatient admission.' USING ERRCODE = '23505';
  END IF;
  SELECT hb.id, hb.daily_rate, hb.status, hb.current_admission_id, hb.branch_id AS bed_branch_id,
         hw.branch_id AS ward_branch_id
    INTO v_bed
    FROM public.hospital_beds hb JOIN public.hospital_wards hw ON hw.id=hb.ward_id AND hw.business_id=hb.business_id
   WHERE hb.business_id=p_business_id AND hb.id=p_bed_id
   FOR UPDATE OF hb, hw;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bed not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_bed.bed_branch_id IS NULL OR v_bed.ward_branch_id IS NULL OR v_bed.bed_branch_id <> v_bed.ward_branch_id THEN
    RAISE EXCEPTION 'Bed and ward must have the same non-null branch.' USING ERRCODE = '23514';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id,v_bed.bed_branch_id) THEN RAISE EXCEPTION 'Not authorised for the bed branch.' USING ERRCODE = '42501'; END IF;
  IF p_visit_id IS NOT NULL AND v_visit.branch_id IS DISTINCT FROM v_bed.bed_branch_id THEN
    RAISE EXCEPTION 'Linked visit and bed must belong to the same branch.' USING ERRCODE = '23514';
  END IF;
  IF v_bed.status <> 'available' OR v_bed.current_admission_id IS NOT NULL THEN RAISE EXCEPTION 'The selected bed is not available.' USING ERRCODE = '23505'; END IF;

  v_admission_number := public.next_admission_number(p_business_id);
  INSERT INTO public.patient_admissions (business_id,branch_id,visit_id,patient_id,admission_number,admitting_doctor_id,attending_doctor_id,admission_reason,admitted_at,expected_discharge_date,status)
  VALUES (p_business_id,v_bed.bed_branch_id,p_visit_id,p_patient_id,v_admission_number,p_admitting_doctor_id,p_attending_doctor_id,v_reason,v_admitted_at,p_expected_discharge_date,'admitted')
  RETURNING id INTO v_admission_id;
  INSERT INTO public.bed_allocations (business_id,branch_id,admission_id,bed_id,assigned_at,daily_rate_applied,billing_mode)
  VALUES (p_business_id,v_bed.bed_branch_id,v_admission_id,v_bed.id,v_admitted_at,v_bed.daily_rate,'daily') RETURNING id INTO v_allocation_id;
  UPDATE public.hospital_beds SET status='occupied',current_admission_id=v_admission_id,updated_at=now()
   WHERE id=v_bed.id AND business_id=p_business_id AND status='available' AND current_admission_id IS NULL;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Bed state changed during admission.' USING ERRCODE = '40001'; END IF;
  IF p_visit_id IS NOT NULL THEN
    UPDATE public.patient_visits SET stage='admitted',updated_at=now()
     WHERE id=p_visit_id AND business_id=p_business_id AND patient_id=p_patient_id;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Linked visit changed during admission.' USING ERRCODE = '40001'; END IF;
  END IF;
  RETURN jsonb_build_object('id',v_admission_id,'admission_number',v_admission_number,'allocation_id',v_allocation_id,'bed_id',v_bed.id,'status','admitted');
END;
$function$;
REVOKE ALL ON FUNCTION public.admit_patient_to_bed(uuid,uuid,uuid,uuid,uuid,uuid,text,date,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admit_patient_to_bed(uuid,uuid,uuid,uuid,uuid,uuid,text,date,timestamptz) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.post_doctor_commissions_to_ledger(
  p_business_id uuid,
  p_earning_ids uuid[],
  p_expense_account_id uuid,
  p_payable_account_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_ids uuid[] := COALESCE(p_earning_ids,'{}'::uuid[]);
  v_count integer;
  v_locked integer;
  v_total numeric;
  v_branch uuid;
  v_journal uuid;
  v_rows integer;
  v_lines jsonb;
  v_key text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL THEN RAISE EXCEPTION 'Business and authenticated actor are required.' USING ERRCODE='42501'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'commissions_write') OR NOT public.can_write_financial_data(p_business_id) THEN
    RAISE EXCEPTION 'Not authorised to post doctor commissions.' USING ERRCODE='42501';
  END IF;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids)=0 OR EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE x IS NULL) THEN RAISE EXCEPTION 'Earning ids are required.' USING ERRCODE='22023'; END IF;
  SELECT count(*)::integer INTO v_count FROM (SELECT DISTINCT unnest(v_ids)) u;
  IF v_count <> cardinality(v_ids) THEN RAISE EXCEPTION 'Duplicate earning ids are not allowed.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM public.doctor_fee_earnings e WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='pending' FOR UPDATE;
  GET DIAGNOSTICS v_locked=ROW_COUNT;
  IF v_locked=0 OR v_locked <> cardinality(v_ids) THEN RAISE EXCEPTION 'All requested earnings must exist and be pending.' USING ERRCODE='40001'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id AND pv.business_id=e.business_id
     WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND (pv.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,pv.branch_id))
  ) THEN RAISE EXCEPTION 'Not authorised for one or more earning branches.' USING ERRCODE='42501'; END IF;
  SELECT pv.branch_id INTO v_branch
    FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id AND pv.business_id=e.business_id
   WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='pending'
   ORDER BY e.id LIMIT 1;
  SELECT sum(e.earned_commission) INTO v_total
    FROM public.doctor_fee_earnings e
   WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='pending';
  IF EXISTS (SELECT 1 FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND pv.branch_id IS DISTINCT FROM v_branch) THEN
    RAISE EXCEPTION 'Post one healthcare branch per journal.' USING ERRCODE='22023';
  END IF;
  v_lines:=jsonb_build_array(
    jsonb_build_object('account_id',p_expense_account_id,'debit',v_total,'credit',0,'description','Accrued doctor fees'),
    jsonb_build_object('account_id',p_payable_account_id,'debit',0,'credit',v_total,'description','Doctor commissions payable'));
  v_key:='doctor-commission:'||array_to_string(ARRAY(SELECT x::text FROM unnest(v_ids) x ORDER BY x),',');
  v_journal:=public.post_financial_journal(p_business_id,CURRENT_DATE,'Accrued Doctor Fees for '||v_count||' clinical visits','DOC-COMM-'||substr(md5(v_key),1,16),'doctor_commission',v_ids[1]::text,v_lines,NULL,NULL,v_branch,NULL,'posted',NULL,v_key);
  UPDATE public.doctor_fee_earnings SET status='posted',journal_entry_id=v_journal,posted_at=now()
   WHERE business_id=p_business_id AND id=ANY(v_ids) AND status='pending';
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows<>v_locked THEN RAISE EXCEPTION 'Earnings changed while posting commissions.' USING ERRCODE='40001'; END IF;
  RETURN v_journal;
END;
$function$;
REVOKE ALL ON FUNCTION public.post_doctor_commissions_to_ledger(uuid,uuid[],uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_doctor_commissions_to_ledger(uuid,uuid[],uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.post_doctor_payout_to_ledger(
  p_business_id uuid,
  p_earning_ids uuid[],
  p_payable_account_id uuid,
  p_payment_account_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_ids uuid[] := COALESCE(p_earning_ids,'{}'::uuid[]);
  v_count integer;
  v_locked integer;
  v_total numeric;
  v_branch uuid;
  v_journal uuid;
  v_rows integer;
  v_lines jsonb;
  v_key text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL THEN RAISE EXCEPTION 'Business and authenticated actor are required.' USING ERRCODE='42501'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'commissions_write') OR NOT public.can_write_financial_data(p_business_id) THEN
    RAISE EXCEPTION 'Not authorised to post doctor payouts.' USING ERRCODE='42501';
  END IF;
  IF cardinality(v_ids) IS NULL OR cardinality(v_ids)=0 OR EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE x IS NULL) THEN RAISE EXCEPTION 'Earning ids are required.' USING ERRCODE='22023'; END IF;
  SELECT count(*)::integer INTO v_count FROM (SELECT DISTINCT unnest(v_ids)) u;
  IF v_count <> cardinality(v_ids) THEN RAISE EXCEPTION 'Duplicate earning ids are not allowed.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM public.doctor_fee_earnings e WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='posted' FOR UPDATE;
  GET DIAGNOSTICS v_locked=ROW_COUNT;
  IF v_locked=0 OR v_locked <> cardinality(v_ids) THEN RAISE EXCEPTION 'All requested earnings must exist and be posted.' USING ERRCODE='40001'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id AND pv.business_id=e.business_id
     WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND (pv.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,pv.branch_id))
  ) THEN RAISE EXCEPTION 'Not authorised for one or more earning branches.' USING ERRCODE='42501'; END IF;
  SELECT pv.branch_id INTO v_branch
    FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id AND pv.business_id=e.business_id
   WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='posted'
   ORDER BY e.id LIMIT 1;
  SELECT sum(e.earned_commission) INTO v_total
    FROM public.doctor_fee_earnings e
   WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND e.status='posted';
  IF EXISTS (SELECT 1 FROM public.doctor_fee_earnings e JOIN public.patient_visits pv ON pv.id=e.visit_id WHERE e.business_id=p_business_id AND e.id=ANY(v_ids) AND pv.branch_id IS DISTINCT FROM v_branch) THEN
    RAISE EXCEPTION 'Pay one healthcare branch per journal.' USING ERRCODE='22023';
  END IF;
  v_lines:=jsonb_build_array(
    jsonb_build_object('account_id',p_payable_account_id,'debit',v_total,'credit',0,'description','Clear accrued doctor commissions payable'),
    jsonb_build_object('account_id',p_payment_account_id,'debit',0,'credit',v_total,'description','Doctor commission payout'));
  v_key:='doctor-payout:'||array_to_string(ARRAY(SELECT x::text FROM unnest(v_ids) x ORDER BY x),',');
  v_journal:=public.post_financial_journal(p_business_id,CURRENT_DATE,'Doctor commission payout for '||v_count||' accruals','DOC-PAY-'||substr(md5(v_key),1,16),'doctor_payout',v_ids[1]::text,v_lines,NULL,NULL,v_branch,NULL,'posted',NULL,v_key);
  UPDATE public.doctor_fee_earnings SET status='paid',payout_journal_entry_id=v_journal,paid_at=now()
   WHERE business_id=p_business_id AND id=ANY(v_ids) AND status='posted';
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows<>v_locked THEN RAISE EXCEPTION 'Earnings changed while posting payout.' USING ERRCODE='40001'; END IF;
  RETURN v_journal;
END;
$function$;
REVOKE ALL ON FUNCTION public.post_doctor_payout_to_ledger(uuid,uuid[],uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_doctor_payout_to_ledger(uuid,uuid[],uuid,uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
