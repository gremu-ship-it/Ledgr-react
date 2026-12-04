# D1 — Sensitivity classification inventory (Gate D prerequisite)

Generated: 2026-12-04T13:44:50.597Z · engine: embedded PostgreSQL 17.10 · migrations replayed: 239
Census: **188 base tables** (relkind breakdown {"r":188,"v":25}) — reconciles with the 188-table register (baseline.md A.5).

## Method

Name/type-pattern heuristics per column (probe header documents every pattern and its limits); table class = highest severity among its columns. Schema-only inventory — **zero business data read**. Context columns (`rls_enabled`, `force_rls`, `policy_count`) carried for the D2 hand-off. Full per-column detail: `D1-classification-inventory.json`.

## Table counts by class

| Class | Tables | Columns |
| :-- | :-: | :-: |
| PHI | 30 | 392 |
| CREDENTIAL | 8 | 20 |
| FINANCIAL | 73 | 616 |
| PII | 4 | 65 |
| OPERATIONAL | 73 | 1568 |

## PHI tables (30)

- `bed_allocations`
- `business_invitations`
- `business_users`
- `businesses`
- `clinical_consultation_addenda`
- `clinical_consultations`
- `clinical_procedure_orders`
- `dispensation_records`
- `doctor_fee_contracts`
- `doctor_fee_earnings`
- `healthcare_appointments`
- `hospital_beds`
- `hospital_wards`
- `inpatient_care_logs`
- `insurance_claim_items`
- `insurance_claims`
- `insurance_providers`
- `invoices`
- `lab_order_items`
- `lab_orders`
- `lab_specimens`
- `medication_batches`
- `patient_admissions`
- `patient_visits`
- `patients`
- `prescription_items`
- `prescriptions`
- `products`
- `radiology_order_items`
- `radiology_orders`

## Tables carrying CREDENTIAL-class columns (10)

- `api_keys(key_hash,key_prefix)`
- `api_usage(api_key,api_key_id)`
- `audit_log(session_id)`
- `business_invitations(token)`
- `business_users(invitation_token)`
- `phone_accounts(temporary_password)`
- `pos_approvals(token)`
- `pos_price_overrides(token)`
- `webhook_deliveries(id,webhook_id,event,payload,status_code,response_body,attempt,delivered_at,created_at)`
- `webhooks(secret)`

## Full table listing by class

### PHI (30)

`bed_allocations` (FORCE) [policies:2]
`business_invitations` [policies:1]
`business_users` [policies:5]
`businesses` [policies:3]
`clinical_consultation_addenda` (FORCE) [policies:2]
`clinical_consultations` (FORCE) [policies:2]
`clinical_procedure_orders` (FORCE) [policies:2]
`dispensation_records` (FORCE) [policies:2]
`doctor_fee_contracts` (FORCE) [policies:2]
`doctor_fee_earnings` (FORCE) [policies:2]
`healthcare_appointments` (FORCE) [policies:2]
`hospital_beds` (FORCE) [policies:2]
`hospital_wards` (FORCE) [policies:2]
`inpatient_care_logs` (FORCE) [policies:2]
`insurance_claim_items` (FORCE) [policies:2]
`insurance_claims` (FORCE) [policies:2]
`insurance_providers` (FORCE) [policies:2]
`invoices` [policies:4]
`lab_order_items` (FORCE) [policies:2]
`lab_orders` (FORCE) [policies:2]
`lab_specimens` (FORCE) [policies:2]
`medication_batches` (FORCE) [policies:2]
`patient_admissions` (FORCE) [policies:2]
`patient_visits` (FORCE) [policies:2]
`patients` (FORCE) [policies:2]
`prescription_items` (FORCE) [policies:2]
`prescriptions` (FORCE) [policies:2]
`products` [policies:5]
`radiology_order_items` (FORCE) [policies:2]
`radiology_orders` (FORCE) [policies:2]

### CREDENTIAL (8)

`api_keys` [policies:2]
`api_usage` [policies:0]
`audit_log` [policies:2]
`phone_accounts` [policies:0]
`pos_approvals` [policies:0]
`pos_price_overrides` [policies:1]
`webhook_deliveries` [policies:1]
`webhooks` [policies:3]

### FINANCIAL (73)

`accounts` [policies:6]
`asset_categories` [policies:5]
`bank_accounts` [policies:4]
`bank_reconciliation_matches` [policies:3]
`bank_statement_import_metadata` [policies:4]
`bank_statement_lines` [policies:4]
`bank_statements` [policies:4]
`boq_items` [policies:2]
`boq_versions` [policies:2]
`budget_lines` [policies:4]
`budgets` [policies:4]
`cash_deposit_lines` [policies:4]
`construction_change_orders` [policies:4]
`construction_material_issues` [policies:1]
`construction_material_returns` [policies:1]
`construction_purchase_order_lines` [policies:1]
`construction_receipt_cost_bases` [policies:1]
`depreciation_schedules` [policies:5]
`employee_allowances` [policies:4]
`employee_deductions` [policies:4]
`employee_pay_components` [policies:4]
`exchange_rates` [policies:3]
`expense_lines` [policies:4]
`expense_payments` [policies:4]
`expenses` [policies:4]
`fixed_assets` [policies:5]
`fx_revaluations` [policies:4]
`inventory_balances` [policies:5]
`invoice_approval_policies` [policies:1]
`invoice_approvals` [policies:1]
`invoice_delivery_events` [policies:2]
`invoice_lines` [policies:4]
`invoice_payments` [policies:4]
`journal_entries` [policies:4]
`journal_lines` [policies:4]
`leave_requests` [policies:4]
`loan_repayments` [policies:1]
`loans` [policies:1]
`manufacturing_cost_sheets` [policies:4]
`partner_invoices` [policies:2]
`partners` [policies:3]
`pay_components` [policies:4]
`pay_run_component_details` [policies:4]
`pay_run_lines` [policies:4]
`pay_runs` [policies:4]
`paye_bands` [policies:5]
`payment_certificates` [policies:1]
`payroll_employee_lines` [policies:4]
`payroll_runs` [policies:4]
`pos_cash_movements` [policies:2]
`pos_corrections` [policies:0]
`pos_held_orders` [policies:0]
`pos_return_lines` [policies:1]
`pos_returns` [policies:1]
`pos_settings` [policies:4]
`pos_shift_closes` [policies:1]
`pos_shift_late_adjustments` [policies:1]
`pos_shifts` [policies:2]
`project_boq_lines` [policies:1]
`project_retention_ledger` [policies:1]
`project_valuations` [policies:1]
`routings` [policies:2]
`share_transactions` [policies:3]
`stock_movements` [policies:5]
`stock_transfer_lines` [policies:5]
`subscription_payments` [policies:2]
`subscription_reminders_sent` [policies:0]
`tax_alerts` [policies:1]
`tax_bands` [policies:4]
`tax_configurations` [policies:5]
`tax_payments` [policies:1]
`tax_returns` [policies:1]
`work_centres` [policies:2]

### PII (4)

`contacts` [policies:6]
`employees` [policies:4]
`profiles` [policies:0]
`user_profiles` [policies:3]

### OPERATIONAL (73)

`accounting_period_events` [policies:1]
`accounting_periods` [policies:5]
`ai_anomaly_logs` [policies:2]
`ai_financial_summaries` [policies:2]
`ai_insights_usage` [policies:0]
`approval_history` [policies:1]
`approval_request_steps` [policies:1]
`approval_requests` [policies:1]
`approval_workflow_steps` [policies:1]
`approval_workflows` [policies:1]
`boq_sections` [policies:2]
`branches` [policies:6]
`business_terms_acceptances` [policies:0]
`cash_deposits` [policies:3]
`cash_forecast_scenarios` [policies:4]
`construction_delivery_note_lines` [policies:1]
`construction_delivery_notes` [policies:1]
`construction_goods_receipt_holds` [policies:1]
`construction_goods_receipt_lines` [policies:1]
`construction_goods_receipt_notes` [policies:1]
`construction_hse_incidents` [policies:3]
`construction_itp_checkpoints` [policies:4]
`construction_itps` [policies:4]
`construction_ncrs` [policies:4]
`construction_procurement_capabilities` [policies:1]
`construction_procurement_grants` [policies:1]
`construction_procurement_sites` [policies:1]
`construction_product_uom_conversions` [policies:1]
`construction_projects` [policies:1]
`construction_purchase_order_events` [policies:1]
`construction_purchase_orders` [policies:1]
`construction_receipt_bill_allocations` [policies:1]
`construction_receipt_inspections` [policies:1]
`construction_receipt_line_reclassifications` [policies:1]
`construction_receipt_posting_policies` [policies:1]
`construction_rfis` [policies:1]
`construction_schedule_tasks` [policies:4]
`construction_supplier_invoice_references` [policies:1]
`construction_task_dependencies` [policies:4]
`construction_toolbox_talks` [policies:4]
`currencies` [policies:1]
`departments` [policies:6]
`employee_contracts` [policies:4]
`inventory_locations` [policies:5]
`leave_balances` [policies:4]
`leave_types` [policies:4]
`manufacturing_bom_lines` [policies:2]
`manufacturing_boms` [policies:2]
`manufacturing_capabilities` [policies:1]
`manufacturing_capability_grants` [policies:1]
`manufacturing_material_transactions` [policies:2]
`manufacturing_mrp_recommendations` [policies:2]
`manufacturing_mrp_runs` [policies:1]
`manufacturing_production_run_lines` [policies:2]
`manufacturing_production_runs` [policies:2]
`manufacturing_work_order_lines` [policies:2]
`manufacturing_work_orders` [policies:2]
`offline_queue_reconciliations` [policies:1]
`partner_admins` [policies:2]
`partner_clients` [policies:2]
`partner_feature_flags` [policies:2]
`partner_staff_assignments` [policies:2]
`pos_terminals` [policies:3]
`product_categories` [policies:5]
`project_purchase_order_boq_links` [policies:1]
`project_status_log` [policies:1]
`project_valuation_lines` [policies:1]
`recurring_invoices` [policies:4]
`routing_steps` [policies:2]
`stock_transfers` [policies:5]
`subcontractor_profiles` [policies:4]
`subcontracts` [policies:4]
`support_agent_usage` [policies:0]

## D2–D9 hand-off notes

- ⚠no-RLS markers above = tables with `relrowsecurity=false` (D2 sweep scope, cross-checked against the 10 known live zero-policy tables in defects.md §RLS-baseline).
- Free-text/jsonb columns are NOT content-classified (D3/D4/D5 sample content).
- CREDENTIAL-column tables feed K-series re-checks and D2 `EXECUTE`/grant audit.

*Probe: `qualification/probes/d1-classification-inventory.test.ts` — read-only catalog queries on a disposable fixture.*