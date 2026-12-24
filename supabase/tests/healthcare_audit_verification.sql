-- Disposable healthcare/ERP authorization and atomicity audit.
-- Run only in a disposable Supabase database (local Docker, CI, or a throwaway
-- free-tier project). Every fixture UUID is synthetic and the outer transaction
-- is unconditionally rolled back. Do NOT remove the final ROLLBACK.
--
-- Coverage is deliberately strongest for role/branch, provisioning, direct RLS,
-- safe rejection, and sequence volatility. Deep invoice/payment/journal, ADT,
-- stock-subledger, and appointment idempotency workflows need chart-of-account,
-- policy, and inventory fixtures; those are marked as explicit TODO stubs below
-- rather than manufacturing financial side effects or asserting unverified data.

BEGIN;
SET LOCAL statement_timeout = '5min';

-- Fixed synthetic fixture IDs; never collide with user-created data.
INSERT INTO public.businesses (
  id, name, base_currency, coa_template, expense_next_number,
  financial_year_start, invoice_next_number, payroll_next_number,
  timezone, vat_registered, operating_models
) VALUES
  ('71000000-0000-4000-8000-000000000001', 'AUDIT ERP Product Sales', 'MWK', 'gaap', 1, '01-01', 1, 1, 'UTC', false, ARRAY['PRODUCT_SALES']),
  ('71000000-0000-4000-8000-000000000002', 'AUDIT ERP Product and Service Sales', 'MWK', 'gaap', 1, '01-01', 1, 1, 'UTC', false, ARRAY['PRODUCT_SALES','SERVICE_SALES']),
  ('71000000-0000-4000-8000-000000000003', 'AUDIT Healthcare Clinic', 'MWK', 'gaap', 1, '01-01', 1, 1, 'UTC', false, ARRAY['HEALTHCARE']),
  ('71000000-0000-4000-8000-000000000004', 'AUDIT Healthcare Multi-Site', 'MWK', 'gaap', 1, '01-01', 1, 1, 'UTC', false, ARRAY['HEALTHCARE']);

-- ERP branches and explicit healthcare North/South branches.
INSERT INTO public.branches (id, business_id, name, code, is_active) VALUES
 ('71100000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','ERP North','EN',true),
 ('71100000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000001','ERP South','ES',true),
 ('71100000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000002','ERP North','EN',true),
 ('71100000-0000-4000-8000-000000000004','71000000-0000-4000-8000-000000000002','ERP South','ES',true),
 ('71100000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000003','North','N',true),
 ('71100000-0000-4000-8000-000000000012','71000000-0000-4000-8000-000000000003','South','S',true),
 ('71100000-0000-4000-8000-000000000021','71000000-0000-4000-8000-000000000004','North','N',true),
 ('71100000-0000-4000-8000-000000000022','71000000-0000-4000-8000-000000000004','South','S',true);

-- Main Branch was provisioned at the healthcare business INSERT. Adding two
-- sites later must not make the trigger invent/reattribute another default.
UPDATE public.businesses SET name = name || ' (trigger no-op)' WHERE id='71000000-0000-4000-8000-000000000004';
INSERT INTO public.inventory_locations (id,business_id,branch_id,name,code,is_default,is_active) VALUES
 ('71200000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012','South pharmacy only','AUD-S',true,true);

INSERT INTO public.user_profiles (id,full_name,is_platform_admin) VALUES
 ('72000000-0000-4000-8000-000000000001','audit reception',false),
 ('72000000-0000-4000-8000-000000000002','audit null clinician',false),
 ('72000000-0000-4000-8000-000000000003','audit owner',false),
 ('72000000-0000-4000-8000-000000000004','audit admin',false),
 ('72000000-0000-4000-8000-000000000005','audit medical director',false),
 ('72000000-0000-4000-8000-000000000006','audit viewer clinician',false),
 ('72000000-0000-4000-8000-000000000007','audit auditor clinician',false),
 ('72000000-0000-4000-8000-000000000008','audit supervisor clinician',false),
 ('72000000-0000-4000-8000-000000000009','audit lab tech',false),
 ('72000000-0000-4000-8000-00000000000a','audit radiologist',false),
 ('72000000-0000-4000-8000-00000000000b','audit pharmacist',false),
 ('72000000-0000-4000-8000-00000000000c','audit accountant billing clerk',false),
 ('72000000-0000-4000-8000-00000000000d','audit sales billing clerk',false),
 ('72000000-0000-4000-8000-00000000000e','audit supervisor billing clerk',false),
 ('72000000-0000-4000-8000-00000000000f','audit cashier billing clerk',false),
 ('72000000-0000-4000-8000-000000000010','audit ERP accountant',false),
 ('72000000-0000-4000-8000-000000000011','audit ERP sales clerk',false);

INSERT INTO public.business_users (business_id,user_id,role,clinical_role,branch_id,is_active) VALUES
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000001','supervisor','reception','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000002','supervisor','clinician',NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000003','owner',NULL,NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000004','admin',NULL,NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000005','supervisor','medical_director',NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000006','viewer','clinician',NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000007','auditor','clinician',NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000008','supervisor','clinician',NULL,true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000009','supervisor','lab_tech','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000a','supervisor','radiologist','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000b','supervisor','pharmacist','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000c','accountant','billing_clerk','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000d','sales_clerk','billing_clerk','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000e','supervisor','billing_clerk','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-00000000000f','cashier','billing_clerk','71100000-0000-4000-8000-000000000011',true),
 ('71000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000010','accountant',NULL,NULL,true),
 ('71000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000011','sales_clerk',NULL,'71100000-0000-4000-8000-000000000004',true);

INSERT INTO public.patients (id,business_id,branch_id,mrn,first_name,last_name,billing_type,status) VALUES
 ('73000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012','AUD-S-0001','Synthetic','South','cash','active');

-- Provisioning and non-healthcare safety checks (run as the disposable DB owner).
DO $$
DECLARE v_default_branch uuid;
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM public.branches WHERE business_id='71000000-0000-4000-8000-000000000001' AND name='Main Branch'), 'PRODUCT_SALES business unexpectedly received a healthcare Main Branch';
  ASSERT NOT EXISTS (SELECT 1 FROM public.branches WHERE business_id='71000000-0000-4000-8000-000000000002' AND name='Main Branch'), 'PRODUCT_SALES,SERVICE_SALES business unexpectedly received a healthcare Main Branch';
  SELECT id INTO v_default_branch FROM public.branches WHERE business_id='71000000-0000-4000-8000-000000000003' AND name='Main Branch' AND is_active AND deleted_at IS NULL;
  ASSERT v_default_branch IS NOT NULL, 'HEALTHCARE insert did not provision Main Branch';
  ASSERT EXISTS (SELECT 1 FROM public.inventory_locations WHERE business_id='71000000-0000-4000-8000-000000000003' AND branch_id=v_default_branch AND is_active), 'Healthcare Main Branch has no active inventory location';
  ASSERT (SELECT count(*)=3 FROM public.branches WHERE business_id='71000000-0000-4000-8000-000000000004'), 'Multi-site clinic branch rows were altered or an extra default was added';
  ASSERT EXISTS (SELECT 1 FROM public.branches WHERE id='71100000-0000-4000-8000-000000000021' AND name='North') AND EXISTS (SELECT 1 FROM public.branches WHERE id='71100000-0000-4000-8000-000000000022' AND name='South'), 'Multi-site clinic branches changed';
END $$;

-- The two stateful helpers called out in the audit must remain VOLATILE.
DO $$
DECLARE v_volatility "char";
BEGIN
  SELECT provolatile INTO v_volatility FROM pg_proc WHERE oid='public.next_specimen_barcode(uuid)'::regprocedure;
  ASSERT v_volatility='v', 'next_specimen_barcode must be VOLATILE';
  SELECT provolatile INTO v_volatility FROM pg_proc WHERE oid='public.reserve_next_document_number(uuid,text)'::regprocedure;
  ASSERT v_volatility='v', 'reserve_next_document_number must be VOLATILE';
END $$;

-- Station matrix, RLS branch isolation, and synthetic JWT identity.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
DO $$
DECLARE v_visible integer;
BEGIN
  ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_read'), 'North reception should read patient station';
  ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'North reception should write patient station';
  ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011'), 'North reception lost North branch access';
  ASSERT NOT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012'), 'North reception crossed into South';
  SELECT count(*) INTO v_visible FROM public.patients WHERE id='73000000-0000-4000-8000-000000000001';
  ASSERT v_visible=0, 'North reception read a South patient through direct table API';
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000002',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_visible integer; v_denied boolean := false;
BEGIN
  ASSERT NOT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011'), 'NULL-branch clinician must fail closed';
  SELECT count(*) INTO v_visible FROM public.patients WHERE id='73000000-0000-4000-8000-000000000001';
  ASSERT v_visible=0, 'NULL-branch clinician read a patient';
  BEGIN
    PERFORM public.post_financial_journal('71000000-0000-4000-8000-000000000003',CURRENT_DATE,'audit null-branch denial',NULL,'manual',NULL,'[]'::jsonb,'MWK',1,'71100000-0000-4000-8000-000000000011');
  EXCEPTION WHEN OTHERS THEN v_denied := true;
  END;
  ASSERT v_denied, 'NULL-branch clinical member posted a financial journal';
END $$;
RESET ROLE;

-- Global healthcare principals remain branch-global; station restrictions are
-- still role-aware for clinical/non-clinical memberships.
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000003',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011'), 'owner lost global North access';
  ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012'), 'owner lost global South access';
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000004',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012'), 'admin lost global South access'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000005',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000005","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012'), 'medical_director lost global South access'; END $$;
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000006',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000006","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT NOT public.can_write_clinical_notes('71000000-0000-4000-8000-000000000003'), 'viewer+clinician must not write clinical notes';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','prescription_write'), 'viewer+clinician must not write prescriptions';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'viewer+clinician must not write patients';
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000007',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000007","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT NOT public.can_read_clinical_notes('71000000-0000-4000-8000-000000000003'), 'auditor+clinician must not read clinical notes';
  ASSERT NOT public.can_write_clinical_notes('71000000-0000-4000-8000-000000000003'), 'auditor+clinician must not write clinical notes';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'auditor+clinician must not write patients';
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000008',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000008","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','prescription_write'), 'supervisor+clinician must write prescriptions';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','pharmacy_write'), 'supervisor+clinician must not have pharmacist authority';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','billing_read'), 'supervisor+clinician must not read billing';
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','commissions_read'), 'supervisor+clinician must not read commissions';
END $$;
RESET ROLE;

-- Role × action edges requested by the audit, plus billing_clerk base-role gate.
DO $$
BEGIN
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write') IS NULL;
END $$;
-- The following actor-specific checks are kept as one query matrix so any
-- action-map drift is easy to inspect. All users here have synthetic IDs.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000009',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000009","role":"authenticated"}',true);
DO $$ BEGIN ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'lab_tech must not write patients'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000a',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000a","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'radiologist must not write patients'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000b',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000b","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','patients_write'), 'pharmacist must not write patients';
  ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','pharmacy_write'), 'pharmacist must have pharmacy_write';
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000c',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000c","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','billing_station_write'), 'accountant+billing_clerk should bill';
  ASSERT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011'), 'accountant+billing_clerk lost North';
  ASSERT NOT public.can_access_healthcare_branch('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012'), 'accountant+billing_clerk crossed to South';
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000d',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000d","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','billing_station_write'), 'sales_clerk+billing_clerk should bill'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000e',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000e","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','billing_station_write'), 'supervisor+billing_clerk must be denied'; END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000f',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000f","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT NOT public.can_access_healthcare_station('71000000-0000-4000-8000-000000000003','billing_station_write'), 'cashier+billing_clerk must be denied'; END $$;
RESET ROLE;

-- Shared ERP authority helpers remain independent of healthcare station RBAC.
-- Sales clerks can create sales documents, but must not receive core ledger
-- write authority. This proves the role boundary and cross-branch grant only.
-- Actual create/read/pay invoice and journal round trips remain TODO-stubbed
-- until the disposable fixture seeds complete contacts, accounts, periods,
-- payment methods, and a balanced journal chart.
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000010',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000010","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT public.can_write_financial_data('71000000-0000-4000-8000-000000000001'), 'ERP accountant lost financial write access';
  ASSERT public.can_read_financial_data('71000000-0000-4000-8000-000000000001'), 'ERP accountant lost financial read access';
  ASSERT public.can_access_branch('71000000-0000-4000-8000-000000000001','71100000-0000-4000-8000-000000000002'), 'ERP accountant lost cross-branch access';
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000011',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000011","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT public.can_write_sales_invoice_data('71000000-0000-4000-8000-000000000002'), 'ERP sales_clerk lost sales-invoice write access';
  ASSERT NOT public.can_write_financial_data('71000000-0000-4000-8000-000000000002'), 'ERP sales_clerk gained core financial write access';
  ASSERT NOT public.can_read_financial_data('71000000-0000-4000-8000-000000000002'), 'ERP sales_clerk gained core financial read access';
  ASSERT public.can_access_branch('71000000-0000-4000-8000-000000000002','71100000-0000-4000-8000-000000000004'), 'ERP sales_clerk lost assigned-branch access';
  ASSERT NOT public.can_access_branch('71000000-0000-4000-8000-000000000002','71100000-0000-4000-8000-000000000003'), 'ERP sales_clerk crossed into an unassigned branch';
END $$;
RESET ROLE;

-- Sequence uniqueness using owner access. All output values are compared only
-- inside this transaction; counter writes are rolled back at the end.
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-000000000003',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE a text; b text;
BEGIN
  a:=public.next_patient_mrn('71000000-0000-4000-8000-000000000003',2098); b:=public.next_patient_mrn('71000000-0000-4000-8000-000000000003',2098); ASSERT a<>b,'MRNs repeated';
  a:=public.next_patient_visit_number('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011',2098); b:=public.next_patient_visit_number('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011',2098); ASSERT a<>b,'visit numbers repeated';
  a:=public.next_healthcare_queue_token('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011','2098-01-01'); b:=public.next_healthcare_queue_token('71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011','2098-01-01'); ASSERT a<>b,'queue tokens repeated';
  a:=public.next_claim_number('71000000-0000-4000-8000-000000000003'); b:=public.next_claim_number('71000000-0000-4000-8000-000000000003'); ASSERT a<>b,'claim numbers repeated';
  a:=public.next_specimen_barcode('71000000-0000-4000-8000-000000000003'); b:=public.next_specimen_barcode('71000000-0000-4000-8000-000000000003'); ASSERT a<>b,'specimen barcodes repeated';
  a:=public.reserve_next_document_number('71000000-0000-4000-8000-000000000003','invoice'); b:=public.reserve_next_document_number('71000000-0000-4000-8000-000000000003','invoice'); ASSERT a<>b,'invoice document numbers repeated';
END $$;
RESET ROLE;

-- receive_medication_batch must reject a NULL branch, a NULL location even
-- when the branch has an active default store, and a location outside the
-- selected branch. Rejections leave no batch or journal row.
INSERT INTO public.inventory_locations (id,business_id,branch_id,name,code,is_default,is_active)
VALUES
 ('71200000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000012','Audit South only','AUD-S2',false,true),
 ('71200000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000003','71100000-0000-4000-8000-000000000011','Audit North default','AUD-N1',true,true);
SELECT set_config('ledgr.audit_pharmacy_branch','71100000-0000-4000-8000-000000000011',true);
SELECT set_config('ledgr.audit_has_branch_default',
  CASE WHEN EXISTS (SELECT 1 FROM public.inventory_locations
    WHERE business_id='71000000-0000-4000-8000-000000000003'
      AND branch_id='71100000-0000-4000-8000-000000000011'
      AND is_active IS TRUE AND is_default IS TRUE) THEN 'true' ELSE 'false' END, true);
SELECT set_config('request.jwt.claim.sub','72000000-0000-4000-8000-00000000000b',true);
SELECT set_config('request.jwt.claims','{"sub":"72000000-0000-4000-8000-00000000000b","role":"authenticated"}',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_denied boolean; v_message text; v_branch uuid;
BEGIN
  v_branch:=current_setting('ledgr.audit_pharmacy_branch',true)::uuid;
  ASSERT v_branch='71100000-0000-4000-8000-000000000011', 'pharmacist branch fixture is missing';
  ASSERT current_setting('ledgr.audit_has_branch_default',true)='true',
    'the NULL-location probe requires an active branch default to prove it is not inferred';

  v_denied:=false;
  BEGIN PERFORM public.receive_medication_batch(
    '71000000-0000-4000-8000-000000000003','Audit medication','AUD-NULL-BRANCH',1,CURRENT_DATE+30,
    NULL,'71200000-0000-4000-8000-000000000002',0,CURRENT_DATE,NULL,NULL,NULL,NULL
  );
  EXCEPTION WHEN OTHERS THEN v_denied:=true; END;
  ASSERT v_denied, 'receive_medication_batch accepted NULL branch';
  v_denied:=false;
  BEGIN PERFORM public.receive_medication_batch(
    '71000000-0000-4000-8000-000000000003','Audit medication','AUD-CROSS-BRANCH',1,CURRENT_DATE+30,
    NULL,'71200000-0000-4000-8000-000000000002',0,CURRENT_DATE,NULL,NULL,NULL,v_branch
  );
  EXCEPTION WHEN OTHERS THEN v_denied:=true; END;
  ASSERT v_denied, 'receive_medication_batch accepted a South location for North branch';

  v_message:=NULL;
  BEGIN PERFORM public.receive_medication_batch(
    '71000000-0000-4000-8000-000000000003','Audit medication','AUD-NULL-LOCATION',1,CURRENT_DATE+30,
    NULL,NULL,0,CURRENT_DATE,NULL,NULL,NULL,v_branch
  );
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_message=MESSAGE_TEXT; END;
  ASSERT v_message ILIKE '%explicit pharmacy inventory location%',
    'receive_medication_batch inferred a branch default instead of rejecting NULL location';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM public.medication_batches
    WHERE business_id='71000000-0000-4000-8000-000000000003'
      AND batch_number IN ('AUD-NULL-BRANCH','AUD-CROSS-BRANCH','AUD-NULL-LOCATION')),
    'a rejected receipt left a medication_batches row';
  ASSERT NOT EXISTS (SELECT 1 FROM public.stock_movements
    WHERE business_id='71000000-0000-4000-8000-000000000003'
      AND reference IN ('BATCH-AUD-NULL-BRANCH','BATCH-AUD-CROSS-BRANCH','BATCH-AUD-NULL-LOCATION')),
    'a rejected receipt left a stock movement';
  ASSERT NOT EXISTS (SELECT 1 FROM public.journal_entries
    WHERE business_id='71000000-0000-4000-8000-000000000003'
      AND description ILIKE '%Audit medication%'),
    'a rejected receipt left an inventory journal';
END $$;

-- EXPLICIT FIXTURE STUBS (not asserted here):
-- * Invoice/finalize/pay/claim acceptance and South/NULL visit rejection need
--   contacts, tax/account/period/payment seed rows; include exact methods in a
--   next expansion before treating this script as a full finance regression.
-- * Supervisor/pharmacist RPC denial and billing_clerk finalize/pay/settle
--   denial are covered by action/branch predicates above, but their complete
--   RPC payload round trips are not invoked here.
-- * Dispense insufficient-stock/no-COGS rollback requires a prescription,
--   batch, product, location ledger and balanced inventory/COGS chart.
-- * Appointment repeat-check-in, bed admission/discharge, admitted invoice
--   rejection, source-key duplicate/supplemental billing, and incomplete-payment
--   completion guard are intentionally stubbed until full synthetic healthcare
--   admission/claim/invoice fixtures are available. No live writes are made.

ROLLBACK;
