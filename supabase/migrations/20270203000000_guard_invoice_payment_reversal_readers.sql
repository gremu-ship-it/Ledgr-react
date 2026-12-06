-- ============================================================================
-- Invoice-payment reversal-link authority and active-payment reader foundation.
--
-- This is intentionally the reader/guard half of the document-correction
-- release. It creates no client-callable invoice-payment reversal command.
-- A later, authorised SECURITY DEFINER document command can use the private
-- bridge below to atomically mark one non-POS payment reversed. Direct DML
-- cannot create, change, or clear the link.
--
-- The active-payment view keeps the five approved non-POS readers unchanged
-- until such a link exists. POS correction readers/functions are deliberately
-- outside this migration and remain on their existing correction route.
-- ============================================================================

ALTER TABLE public.invoice_payments
  ADD COLUMN IF NOT EXISTS reversal_journal_entry_id uuid,
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invoice_payments_reversal_journal_entry_id_fkey'
      AND conrelid = 'public.invoice_payments'::regclass
  ) THEN
    ALTER TABLE public.invoice_payments
      ADD CONSTRAINT invoice_payments_reversal_journal_entry_id_fkey
      FOREIGN KEY (reversal_journal_entry_id)
      REFERENCES public.journal_entries(id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invoice_payments_reversal_link_consistency'
      AND conrelid = 'public.invoice_payments'::regclass
  ) THEN
    ALTER TABLE public.invoice_payments
      ADD CONSTRAINT invoice_payments_reversal_link_consistency
      CHECK (
        (reversal_journal_entry_id IS NULL AND reversed_at IS NULL)
        OR (reversal_journal_entry_id IS NOT NULL AND reversed_at IS NOT NULL)
      );
  END IF;
END;
$$;

COMMENT ON COLUMN public.invoice_payments.reversal_journal_entry_id IS
  'The posted mirror journal created by a future authorised non-POS invoice-payment reversal command. Direct client assignment is refused.';
COMMENT ON COLUMN public.invoice_payments.reversed_at IS
  'Timestamp recorded atomically with reversal_journal_entry_id by a future authorised non-POS invoice-payment reversal command.';

CREATE SCHEMA IF NOT EXISTS ledgr_private;
REVOKE ALL ON SCHEMA ledgr_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS ledgr_private.invoice_payment_reversal_context (
  backend_pid integer NOT NULL,
  transaction_id bigint NOT NULL,
  invoice_payment_id uuid NOT NULL REFERENCES public.invoice_payments(id) ON DELETE CASCADE,
  reversal_journal_entry_id uuid NOT NULL REFERENCES public.journal_entries(id),
  reversed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (backend_pid, transaction_id, invoice_payment_id)
);

ALTER TABLE ledgr_private.invoice_payment_reversal_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ledgr_private.invoice_payment_reversal_context
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE ledgr_private.invoice_payment_reversal_context IS
  'Private transaction-local marker consumed by the invoice_payments reversal-link trigger. No API role receives table or bridge privileges.';

CREATE OR REPLACE FUNCTION ledgr_private._ledgr_guard_invoice_payment_reversal_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trusted_command boolean := false;
BEGIN
  -- A reversal link is never meaningful on INSERT: a payment must exist before
  -- its future command can lock it and attach its posted mirror journal.
  IF TG_OP = 'INSERT' THEN
    IF NEW.reversal_journal_entry_id IS NOT NULL OR NEW.reversed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Invoice-payment reversal links may only be set by an authorised command.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.reversal_journal_entry_id IS NOT DISTINCT FROM OLD.reversal_journal_entry_id
     AND NEW.reversed_at IS NOT DISTINCT FROM OLD.reversed_at THEN
    RETURN NEW;
  END IF;

  -- The exact backend, transaction, payment, journal, and timestamp must be
  -- present. A marker cannot be replayed after a pooled connection is reused,
  -- and cannot be used to alter a different payment or reversal journal.
  SELECT EXISTS (
    SELECT 1
    FROM ledgr_private.invoice_payment_reversal_context c
    WHERE c.backend_pid = pg_backend_pid()
      AND c.transaction_id = txid_current()
      AND c.invoice_payment_id = NEW.id
      AND c.reversal_journal_entry_id = NEW.reversal_journal_entry_id
      AND c.reversed_at = NEW.reversed_at
  ) INTO v_trusted_command;

  IF NOT v_trusted_command THEN
    RAISE EXCEPTION 'Invoice-payment reversal links may only be set by an authorised command.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ledgr_private._ledgr_refuse_pos_invoice_payment_reversal_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_pos boolean := false;
BEGIN
  IF NEW.reversal_journal_entry_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.reversal_journal_entry_id IS NOT DISTINCT FROM OLD.reversal_journal_entry_id THEN
    RETURN NEW;
  END IF;

  SELECT i.pos_shift_id IS NOT NULL
    INTO v_is_pos
    FROM public.invoices i
   WHERE i.id = NEW.invoice_id
     AND i.business_id = NEW.business_id;

  IF COALESCE(v_is_pos, false) THEN
    RAISE EXCEPTION 'POS invoice payments must use the POS correction workflow.'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoice_payments_aa_refuse_pos_reversal_link ON public.invoice_payments;
CREATE TRIGGER trg_invoice_payments_aa_refuse_pos_reversal_link
  BEFORE INSERT OR UPDATE OF reversal_journal_entry_id ON public.invoice_payments
  FOR EACH ROW EXECUTE FUNCTION ledgr_private._ledgr_refuse_pos_invoice_payment_reversal_link();

DROP TRIGGER IF EXISTS trg_invoice_payments_zz_reversal_link_command_guard ON public.invoice_payments;
CREATE TRIGGER trg_invoice_payments_zz_reversal_link_command_guard
  BEFORE INSERT OR UPDATE OF reversal_journal_entry_id, reversed_at ON public.invoice_payments
  FOR EACH ROW EXECUTE FUNCTION ledgr_private._ledgr_guard_invoice_payment_reversal_link();

REVOKE ALL ON FUNCTION ledgr_private._ledgr_guard_invoice_payment_reversal_link()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION ledgr_private._ledgr_refuse_pos_invoice_payment_reversal_link()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION ledgr_private.run_trusted_invoice_payment_reversal_command(
  p_invoice_payment_id uuid,
  p_reversal_journal_entry_id uuid,
  p_reversed_at timestamptz DEFAULT now()
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payment public.invoice_payments%ROWTYPE;
  v_reversal public.journal_entries%ROWTYPE;
BEGIN
  IF p_invoice_payment_id IS NULL OR p_reversal_journal_entry_id IS NULL
     OR p_reversed_at IS NULL THEN
    RAISE EXCEPTION 'Payment, reversal journal, and reversal timestamp are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_payment
    FROM public.invoice_payments
   WHERE id = p_invoice_payment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice payment % was not found.', p_invoice_payment_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_payment.reversal_journal_entry_id IS NOT NULL OR v_payment.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invoice payment % has already been reversed.', p_invoice_payment_id
      USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_reversal
    FROM public.journal_entries
   WHERE id = p_reversal_journal_entry_id;
  IF NOT FOUND OR v_reversal.business_id IS DISTINCT FROM v_payment.business_id THEN
    RAISE EXCEPTION 'The reversal journal must belong to the invoice payment business.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO ledgr_private.invoice_payment_reversal_context (
    backend_pid,
    transaction_id,
    invoice_payment_id,
    reversal_journal_entry_id,
    reversed_at
  ) VALUES (
    pg_backend_pid(),
    txid_current(),
    p_invoice_payment_id,
    p_reversal_journal_entry_id,
    p_reversed_at
  );

  BEGIN
    UPDATE public.invoice_payments
       SET reversal_journal_entry_id = p_reversal_journal_entry_id,
           reversed_at = p_reversed_at
     WHERE id = p_invoice_payment_id
       AND business_id = v_payment.business_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice payment % was not updated.', p_invoice_payment_id
        USING ERRCODE = 'P0002';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM ledgr_private.invoice_payment_reversal_context
     WHERE backend_pid = pg_backend_pid()
       AND transaction_id = txid_current()
       AND invoice_payment_id = p_invoice_payment_id;
    RAISE;
  END;

  DELETE FROM ledgr_private.invoice_payment_reversal_context
   WHERE backend_pid = pg_backend_pid()
     AND transaction_id = txid_current()
     AND invoice_payment_id = p_invoice_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION ledgr_private.run_trusted_invoice_payment_reversal_command(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION ledgr_private.run_trusted_invoice_payment_reversal_command(uuid, uuid, timestamptz) IS
  'Private bridge for a future authorised SECURITY DEFINER invoice-payment reversal command. It creates and clears the exact transaction marker consumed by the reversal-link guard.';

CREATE OR REPLACE VIEW public.v_active_invoice_payments
WITH (security_invoker = true)
AS
SELECT ip.*
FROM public.invoice_payments ip
WHERE ip.reversal_journal_entry_id IS NULL;

REVOKE ALL ON TABLE public.v_active_invoice_payments FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.v_active_invoice_payments TO authenticated, service_role;

COMMENT ON VIEW public.v_active_invoice_payments IS
  'Security-invoker projection of invoice payments that have not been linked to a future authorised reversal journal.';

-- v_ai_kpis: only payment-timing aggregates use the active-payment projection.
CREATE OR REPLACE VIEW public.v_ai_kpis
WITH (security_invoker = true)
AS
with bounds as (
  select date_trunc('month', current_date)::date as period_start,
         (date_trunc('month', current_date) + interval '1 month - 1 day')::date as period_end
),
rev_branch as (
  select r.business_id, r.branch_id, sum(r.amount_base) as revenue
  from public.v_ai_revenue_invoices r, bounds b
  where r.issue_date between b.period_start and current_date
  group by r.business_id, r.branch_id
),
rev_business as (
  select r.business_id, sum(r.amount_base) as revenue
  from public.v_ai_revenue_invoices r, bounds b
  where r.issue_date between b.period_start and current_date
  group by r.business_id
),
exp_branch as (
  select e.business_id, e.branch_id, sum(e.amount_base) as expenses
  from public.v_ai_expense_docs e, bounds b
  where e.expense_date between b.period_start and current_date
  group by e.business_id, e.branch_id
),
exp_business as (
  select e.business_id, sum(e.amount_base) as expenses
  from public.v_ai_expense_docs e, bounds b
  where e.expense_date between b.period_start and current_date
  group by e.business_id
),
ar_branch as (
  select r.business_id, r.branch_id,
         sum(r.amount_outstanding) as receivables_total,
         sum(case when r.due_date is not null and r.due_date < current_date then r.amount_outstanding else 0 end) as overdue_total,
         count(*) filter (where r.amount_outstanding > 0) as open_invoice_count
  from public.v_ai_revenue_invoices r
  where r.amount_outstanding > 0
  group by r.business_id, r.branch_id
),
ar_business as (
  select r.business_id,
         sum(r.amount_outstanding) as receivables_total,
         sum(case when r.due_date is not null and r.due_date < current_date then r.amount_outstanding else 0 end) as overdue_total,
         count(*) filter (where r.amount_outstanding > 0) as open_invoice_count
  from public.v_ai_revenue_invoices r
  where r.amount_outstanding > 0
  group by r.business_id
),
ap_branch as (
  select e.business_id, e.branch_id, sum(e.amount_outstanding) as payables_total
  from public.v_ai_expense_docs e
  where e.amount_outstanding > 0
  group by e.business_id, e.branch_id
),
ap_business as (
  select e.business_id, sum(e.amount_outstanding) as payables_total
  from public.v_ai_expense_docs e
  where e.amount_outstanding > 0
  group by e.business_id
),
cash_opening_branch as (
  select business_id, branch_id, sum(opening_balance) as opening_balance
  from public.v_ai_cash_accounts
  group by business_id, branch_id
),
cash_opening_business as (
  select business_id, sum(opening_balance) as opening_balance
  from public.v_ai_cash_accounts
  group by business_id
),
cash_movement_branch as (
  select business_id, branch_id, sum(net_cash) as movement
  from public.v_ai_cash_movements
  where entry_date <= current_date
  group by business_id, branch_id
),
cash_movement_business as (
  select business_id, sum(net_cash) as movement
  from public.v_ai_cash_movements
  where entry_date <= current_date
  group by business_id
),
paid_branch as (
  select ip.business_id, i.branch_id, avg((ip.payment_date - i.issue_date))::numeric as avg_days_to_pay
  from public.v_active_invoice_payments ip
  join public.invoices i on i.id = ip.invoice_id and i.business_id = ip.business_id
  where ip.payment_date >= current_date - interval '180 days'
    and i.deleted_at is null
    and ip.payment_date >= i.issue_date
  group by ip.business_id, i.branch_id
),
paid_business as (
  select ip.business_id, avg((ip.payment_date - i.issue_date))::numeric as avg_days_to_pay
  from public.v_active_invoice_payments ip
  join public.invoices i on i.id = ip.invoice_id and i.business_id = ip.business_id
  where ip.payment_date >= current_date - interval '180 days'
    and i.deleted_at is null
    and ip.payment_date >= i.issue_date
  group by ip.business_id
)
-- Business-wide rows (branch_id null)
select
  b.id as business_id,
  null::uuid as branch_id,
  bo.period_start,
  bo.period_end,
  round(coalesce(rb.revenue,0),2) as revenue_mtd,
  round(coalesce(eb.expenses,0),2) as expenses_mtd,
  round(coalesce(rb.revenue,0) - coalesce(eb.expenses,0),2) as net_profit_mtd,
  case when coalesce(rb.revenue,0) > 0 then round(((coalesce(rb.revenue,0) - coalesce(eb.expenses,0)) / rb.revenue)*100,2) else null end as profit_margin_pct,
  round(coalesce(co.opening_balance,0) + coalesce(cm.movement,0),2) as cash_balance,
  round(coalesce(ab.receivables_total,0),2) as receivables_total,
  round(coalesce(ab.overdue_total,0),2) as overdue_total,
  coalesce(ab.open_invoice_count,0) as open_invoice_count,
  round(coalesce(ap.payables_total,0),2) as payables_total,
  case when pb.avg_days_to_pay is null then null else round(pb.avg_days_to_pay,1) end as avg_days_to_pay,
  case when coalesce(rb.revenue,0) > 0 then round((coalesce(eb.expenses,0) / rb.revenue)*100,2) else null end as expense_ratio_pct
from public.businesses b
cross join bounds bo
left join rev_business rb on rb.business_id = b.id
left join exp_business eb on eb.business_id = b.id
left join ar_business ab on ab.business_id = b.id
left join ap_business ap on ap.business_id = b.id
left join cash_opening_business co on co.business_id = b.id
left join cash_movement_business cm on cm.business_id = b.id
left join paid_business pb on pb.business_id = b.id
where b.deleted_at is null
  and (auth.uid() is null or public.is_business_member(b.id))

union all

-- Per-branch rows
select
  b.id as business_id,
  br.id as branch_id,
  bo.period_start,
  bo.period_end,
  round(coalesce(rev.revenue,0),2) as revenue_mtd,
  round(coalesce(exp.expenses,0),2) as expenses_mtd,
  round(coalesce(rev.revenue,0) - coalesce(exp.expenses,0),2) as net_profit_mtd,
  case when coalesce(rev.revenue,0) > 0 then round(((coalesce(rev.revenue,0) - coalesce(exp.expenses,0)) / rev.revenue)*100,2) else null end as profit_margin_pct,
  round(coalesce(co.opening_balance,0) + coalesce(cm.movement,0),2) as cash_balance,
  round(coalesce(ar.receivables_total,0),2) as receivables_total,
  round(coalesce(ar.overdue_total,0),2) as overdue_total,
  coalesce(ar.open_invoice_count,0) as open_invoice_count,
  round(coalesce(ap.payables_total,0),2) as payables_total,
  case when paid.avg_days_to_pay is null then null else round(paid.avg_days_to_pay,1) end as avg_days_to_pay,
  case when coalesce(rev.revenue,0) > 0 then round((coalesce(exp.expenses,0) / rev.revenue)*100,2) else null end as expense_ratio_pct
from public.businesses b
join public.branches br on br.business_id = b.id
cross join bounds bo
left join rev_branch rev on rev.business_id = b.id and rev.branch_id = br.id
left join exp_branch exp on exp.business_id = b.id and exp.branch_id = br.id
left join ar_branch ar on ar.business_id = b.id and ar.branch_id = br.id
left join ap_branch ap on ap.business_id = b.id and ap.branch_id = br.id
left join cash_opening_branch co on co.business_id = b.id and co.branch_id = br.id
left join cash_movement_branch cm on cm.business_id = b.id and cm.branch_id = br.id
left join paid_branch paid on paid.business_id = b.id and paid.branch_id = br.id
where b.deleted_at is null
  and (auth.uid() is null or public.is_business_member(b.id));

CREATE OR REPLACE FUNCTION public.generate_cash_forecast(
  p_business_id uuid,
  p_horizon_months integer DEFAULT 12,
  p_receivable_delay_days integer DEFAULT 0,
  p_payable_delay_days integer DEFAULT 0,
  p_payroll_growth_percent numeric DEFAULT 0,
  p_include_construction boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base_currency text;
  v_include_construction boolean := false;
  v_as_of_date date := current_date;
  v_first_month date := date_trunc('month', current_date)::date;
  v_opening_balance numeric := 0;
  v_average_monthly_payroll numeric := 0;
  v_months jsonb := '[]'::jsonb;
  v_source_counts jsonb := '{}'::jsonb;
  v_shortfall_months integer := 0;
  v_unpriced_po_count integer := 0;
  v_foreign_po_count integer := 0;
  v_foreign_cash_account_count integer := 0;
  v_unlinked_certificate_count integer := 0;
  v_estimated_retention_count integer := 0;
BEGIN
  IF p_business_id IS NULL OR NOT public.is_business_member(p_business_id) THEN
    RAISE EXCEPTION 'Access denied to business.' USING ERRCODE = '42501';
  END IF;
  IF p_horizon_months IS NULL OR p_horizon_months < 1 OR p_horizon_months > 12
     OR p_receivable_delay_days IS NULL OR p_receivable_delay_days < 0 OR p_receivable_delay_days > 365
     OR p_payable_delay_days IS NULL OR p_payable_delay_days < 0 OR p_payable_delay_days > 365
     OR p_payroll_growth_percent IS NULL
     OR p_payroll_growth_percent < -100 OR p_payroll_growth_percent > 300
     OR p_include_construction IS NULL THEN
    RAISE EXCEPTION 'Invalid forecast assumptions.' USING ERRCODE = '22023';
  END IF;

  SELECT b.base_currency INTO v_base_currency
    FROM public.businesses b
   WHERE b.id = p_business_id;
  IF v_base_currency IS NULL THEN
    RAISE EXCEPTION 'Business base currency is unavailable.' USING ERRCODE = '22023';
  END IF;

  -- Same cash-equivalent account definition used by FinancialStatementRepository:
  -- active bank accounts plus the standard petty-cash/mobile-money accounts.
  -- Journal movement is already translated to business base currency in amount_base.
  SELECT COALESCE(SUM(
    CASE WHEN a.currency = v_base_currency THEN a.opening_balance ELSE 0 END
      + COALESCE(movements.signed_base_movement, 0)
  ), 0)
    INTO v_opening_balance
    FROM public.accounts a
    LEFT JOIN LATERAL (
      SELECT SUM(
        CASE
          WHEN a.normal_balance = 'debit' AND jl.is_debit THEN jl.amount_base
          WHEN a.normal_balance = 'debit' AND NOT jl.is_debit THEN -jl.amount_base
          WHEN a.normal_balance <> 'debit' AND jl.is_debit THEN -jl.amount_base
          ELSE jl.amount_base
        END
      ) AS signed_base_movement
        FROM public.journal_lines jl
        JOIN public.journal_entries je
          ON je.id = jl.journal_entry_id
         AND je.business_id = jl.business_id
       WHERE jl.business_id = p_business_id
         AND jl.account_id = a.id
         AND je.status IN ('posted'::public.journal_status, 'reversed'::public.journal_status)
         AND je.entry_date <= v_as_of_date
         AND public.can_access_branch(p_business_id, je.branch_id)
         AND (jl.branch_id IS NULL OR public.can_access_branch(p_business_id, jl.branch_id))
    ) movements ON true
   WHERE a.business_id = p_business_id
     AND a.is_active
     AND a.deleted_at IS NULL
     AND (a.is_bank_account OR a.code IN ('1110', '1115', '1125', '1126'))
     AND public.can_access_branch(p_business_id, a.branch_id);

  SELECT count(*) INTO v_foreign_cash_account_count
    FROM public.accounts a
   WHERE a.business_id = p_business_id
     AND a.is_active
     AND a.deleted_at IS NULL
     AND a.currency <> v_base_currency
     AND (a.is_bank_account OR a.code IN ('1110', '1115', '1125', '1126'))
     AND public.can_access_branch(p_business_id, a.branch_id);

  -- Average paid payroll across the last three completed calendar months;
  -- each month, including a zero month, is included in the average.
  SELECT COALESCE(AVG(month_total), 0)
    INTO v_average_monthly_payroll
    FROM (
      SELECT month_start,
        COALESCE((
          SELECT SUM(pr.total_net)
            FROM public.payroll_runs pr
           WHERE pr.business_id = p_business_id
             AND pr.status = 'paid'::public.payroll_status
             AND date_trunc('month', pr.pay_date)::date = history_month.month_start
        ), 0) AS month_total
        FROM generate_series(
          (v_first_month - interval '3 months')::date,
          (v_first_month - interval '1 month')::date,
          interval '1 month'
        ) AS history_month(month_start)
    ) payroll_history;

  v_include_construction := p_include_construction
    AND COALESCE(cardinality(public.construction_procurement_capabilities_for(p_business_id)), 0) > 0;

  IF v_include_construction THEN
    SELECT count(*) FILTER (WHERE l.expected_unit_price IS NULL),
           count(*) FILTER (WHERE o.currency <> v_base_currency)
      INTO v_unpriced_po_count, v_foreign_po_count
      FROM public.construction_purchase_orders o
      JOIN public.construction_purchase_order_lines l
        ON l.po_id = o.id AND l.business_id = p_business_id
     WHERE o.business_id = p_business_id
       AND o.project_id IS NOT NULL
       AND o.status = 'authorized'
       AND (l.expected_unit_price IS NULL OR o.currency <> v_base_currency);

    SELECT count(*) INTO v_unlinked_certificate_count
      FROM public.payment_certificates c
      JOIN public.project_valuations v
        ON v.id = c.valuation_id AND v.project_id = c.project_id
     WHERE c.business_id = p_business_id
       AND c.status IN ('issued', 'partially_paid')
       AND v.invoice_id IS NULL;

    SELECT count(*) INTO v_estimated_retention_count
      FROM (
        SELECT p.id
          FROM public.construction_projects p
          JOIN public.project_retention_ledger r ON r.project_id = p.id
         WHERE p.business_id = p_business_id
           AND p.status = 'closed'
         GROUP BY p.id
        HAVING GREATEST(
          COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'withheld'), 0)
          - COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'released'), 0), 0
        ) > 0
      ) eligible_retention;
  END IF;

  WITH calendar AS (
    SELECT generate_series(
      v_first_month,
      (v_first_month + ((p_horizon_months - 1) || ' months')::interval)::date,
      interval '1 month'
    )::date AS month_start
  ),
  invoice_flows AS (
    SELECT
      date_trunc('month', GREATEST(
        COALESCE(i.due_date, i.issue_date + COALESCE(c.credit_terms_days, 0)::integer)
          + p_receivable_delay_days,
        v_as_of_date
      ))::date AS month_start,
      'receivables'::text AS source,
      CASE
        WHEN i.functional_amount IS NOT NULL AND i.functional_currency = v_base_currency
          THEN GREATEST(i.functional_amount - COALESCE(payments.paid_base, 0), 0)
        ELSE GREATEST(i.total_amount - i.amount_paid, 0)::numeric * COALESCE(i.exchange_rate, 1)
      END AS amount,
      'inflow'::text AS direction
      FROM public.invoices i
      LEFT JOIN public.contacts c
        ON c.id = i.contact_id AND c.business_id = p_business_id
      LEFT JOIN LATERAL (
        SELECT SUM(CASE
          WHEN ip.functional_amount IS NOT NULL AND ip.functional_currency = v_base_currency
            THEN ip.functional_amount
          ELSE ip.amount * COALESCE(ip.exchange_rate, 1)
        END) AS paid_base
          FROM public.v_active_invoice_payments ip
         WHERE ip.business_id = p_business_id
           AND ip.invoice_id = i.id
      ) payments ON true
     WHERE i.business_id = p_business_id
       AND i.deleted_at IS NULL
       AND i.invoice_type = 'invoice'
       AND i.status IN ('sent', 'partially_paid', 'overdue')
       AND i.total_amount > i.amount_paid
       AND public.can_access_branch(p_business_id, i.branch_id)
  ),
  expense_flows AS (
    SELECT
      date_trunc('month', GREATEST(
        COALESCE(e.due_date, e.expense_date) + p_payable_delay_days,
        v_as_of_date
      ))::date AS month_start,
      'payables'::text AS source,
      CASE
        WHEN e.functional_amount IS NOT NULL AND e.functional_currency = v_base_currency
          THEN GREATEST(e.functional_amount - COALESCE(payments.paid_base, 0), 0)
        ELSE GREATEST(e.total_amount - e.amount_paid, 0)::numeric * COALESCE(e.exchange_rate, 1)
      END AS amount,
      'outflow'::text AS direction
      FROM public.expenses e
      LEFT JOIN LATERAL (
        SELECT SUM(CASE
          WHEN ep.functional_amount IS NOT NULL AND ep.functional_currency = v_base_currency
            THEN ep.functional_amount
          ELSE ep.amount * COALESCE(ep.exchange_rate, 1)
        END) AS paid_base
          FROM public.expense_payments ep
         WHERE ep.business_id = p_business_id
           AND ep.expense_id = e.id
      ) payments ON true
     WHERE e.business_id = p_business_id
       AND e.deleted_at IS NULL
       AND e.status NOT IN ('draft', 'void', 'rejected', 'cancelled', 'paid')
       AND e.total_amount > e.amount_paid
       AND public.can_access_branch(p_business_id, e.branch_id)
  ),
  payroll_months AS (
    SELECT cal.month_start,
      COALESCE((
        SELECT SUM(pr.total_net)
          FROM public.payroll_runs pr
         WHERE pr.business_id = p_business_id
           AND pr.status = 'approved'::public.payroll_status
           AND date_trunc('month', pr.pay_date)::date = cal.month_start
      ), 0) AS approved_total,
      GREATEST(
        v_average_monthly_payroll
          * power(1 + p_payroll_growth_percent / 100.0,
                  ((cal.month_start - v_first_month)::numeric / 365.25)),
        0
      ) AS projected_total
      FROM calendar cal
  ),
  payroll_flows AS (
    SELECT month_start,
      'payroll'::text AS source,
      GREATEST(approved_total, projected_total) AS amount,
      'outflow'::text AS direction
      FROM payroll_months
     WHERE GREATEST(approved_total, projected_total) > 0
  ),
  certificate_flows AS (
    SELECT date_trunc('month', GREATEST(
        COALESCE(c.payment_due_date, c.certificate_date) + p_receivable_delay_days,
        v_as_of_date
      ))::date AS month_start,
      'certificates'::text AS source,
      GREATEST(c.net_amount - c.paid_amount, 0)::numeric AS amount,
      'inflow'::text AS direction
      FROM public.payment_certificates c
      JOIN public.project_valuations v
        ON v.id = c.valuation_id AND v.project_id = c.project_id
      JOIN public.construction_projects p
        ON p.id = c.project_id AND p.business_id = p_business_id
     WHERE v_include_construction
       AND c.business_id = p_business_id
       AND c.status IN ('issued', 'partially_paid')
       AND c.net_amount > c.paid_amount
       AND v.invoice_id IS NULL
  ),
  retention_flows AS (
    SELECT date_trunc('month', GREATEST(
        COALESCE(p.end_date, v_as_of_date) + p_receivable_delay_days,
        v_as_of_date
      ))::date AS month_start,
      'retention'::text AS source,
      GREATEST(
        COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'withheld'), 0)
        - COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'released'), 0), 0
      )::numeric AS amount,
      'inflow'::text AS direction
      FROM public.construction_projects p
      JOIN public.project_retention_ledger r ON r.project_id = p.id
     WHERE v_include_construction
       AND p.business_id = p_business_id
       AND p.status = 'closed'
     GROUP BY p.id, p.end_date
    HAVING GREATEST(
        COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'withheld'), 0)
        - COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'released'), 0), 0
      ) > 0
  ),
  po_received AS (
    SELECT rl.po_line_id, SUM(rl.quantity_received) AS quantity_received
      FROM public.construction_goods_receipt_lines rl
     WHERE rl.business_id = p_business_id
     GROUP BY rl.po_line_id
  ),
  po_flows AS (
    SELECT date_trunc('month', GREATEST(
        COALESCE(o.authorized_at::date, o.created_at::date) + p_payable_delay_days,
        v_as_of_date
      ))::date AS month_start,
      'purchase_orders'::text AS source,
      GREATEST(l.quantity_ordered - COALESCE(pr.quantity_received, 0), 0)
        * l.expected_unit_price AS amount,
      'outflow'::text AS direction
      FROM public.construction_purchase_orders o
      JOIN public.construction_purchase_order_lines l
        ON l.po_id = o.id AND l.business_id = p_business_id
      LEFT JOIN po_received pr ON pr.po_line_id = l.id
     WHERE v_include_construction
       AND o.business_id = p_business_id
       AND o.project_id IS NOT NULL
       AND o.status = 'authorized'
       AND o.currency = v_base_currency
       AND l.expected_unit_price IS NOT NULL
       AND l.quantity_ordered > COALESCE(pr.quantity_received, 0)
       AND public.can_access_branch(p_business_id, o.branch_id)
  ),
  raw_flows AS (
    SELECT * FROM invoice_flows
    UNION ALL SELECT * FROM expense_flows
    UNION ALL SELECT * FROM payroll_flows
    UNION ALL SELECT * FROM certificate_flows
    UNION ALL SELECT * FROM retention_flows
    UNION ALL SELECT * FROM po_flows
  ),
  month_totals AS (
    SELECT cal.month_start,
      COALESCE(SUM(f.amount) FILTER (WHERE f.direction = 'inflow'), 0)::numeric AS inflows,
      COALESCE(SUM(f.amount) FILTER (WHERE f.direction = 'outflow'), 0)::numeric AS outflows,
      COALESCE(SUM(f.amount) FILTER (WHERE f.source = 'receivables'), 0)::numeric AS receivables,
      COALESCE(SUM(f.amount) FILTER (WHERE f.source = 'payables'), 0)::numeric AS payables,
      COALESCE(SUM(f.amount) FILTER (WHERE f.source = 'payroll'), 0)::numeric AS payroll,
      COALESCE(SUM(f.amount) FILTER (WHERE f.source IN ('certificates', 'retention')), 0)::numeric AS construction_inflows,
      COALESCE(SUM(f.amount) FILTER (WHERE f.source = 'purchase_orders'), 0)::numeric AS purchase_orders
      FROM calendar cal
      LEFT JOIN raw_flows f ON f.month_start = cal.month_start
     GROUP BY cal.month_start
  ),
  rolled AS (
    SELECT month_start, inflows, outflows, inflows - outflows AS net,
      (v_opening_balance + COALESCE(SUM(inflows - outflows) OVER (
        ORDER BY month_start ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ), 0))::numeric AS opening,
      (v_opening_balance + SUM(inflows - outflows) OVER (
        ORDER BY month_start ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ))::numeric AS closing,
      receivables, payables, payroll, construction_inflows, purchase_orders
      FROM month_totals
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'month', month_start,
      'opening', opening,
      'inflows', inflows,
      'outflows', outflows,
      'net', net,
      'closing', closing,
      'receivables', receivables,
      'payables', payables,
      'payroll', payroll,
      'construction_inflows', construction_inflows,
      'purchase_orders', purchase_orders
    ) ORDER BY month_start), '[]'::jsonb),
    count(*) FILTER (WHERE closing < 0)
    INTO v_months, v_shortfall_months
    FROM rolled;

  WITH po_received AS (
    SELECT rl.po_line_id, SUM(rl.quantity_received) AS quantity_received
      FROM public.construction_goods_receipt_lines rl
     WHERE rl.business_id = p_business_id
     GROUP BY rl.po_line_id
  ), counts AS (
    SELECT f.source, count(*) AS row_count
      FROM (
        SELECT 'receivables'::text AS source FROM public.invoices i
         WHERE i.business_id = p_business_id AND i.deleted_at IS NULL
           AND i.invoice_type = 'invoice' AND i.status IN ('sent', 'partially_paid', 'overdue')
           AND i.total_amount > i.amount_paid
           AND public.can_access_branch(p_business_id, i.branch_id)
        UNION ALL
        SELECT 'payables' FROM public.expenses e
         WHERE e.business_id = p_business_id AND e.deleted_at IS NULL
           AND e.status NOT IN ('draft', 'void', 'rejected', 'cancelled', 'paid')
           AND e.total_amount > e.amount_paid
           AND public.can_access_branch(p_business_id, e.branch_id)
        UNION ALL
        SELECT 'payroll' FROM public.payroll_runs pr
         WHERE pr.business_id = p_business_id
           AND pr.status IN ('paid'::public.payroll_status, 'approved'::public.payroll_status)
           AND pr.pay_date >= v_first_month - interval '3 months'
        UNION ALL
        SELECT 'certificates' FROM public.payment_certificates c
         JOIN public.project_valuations v ON v.id = c.valuation_id AND v.project_id = c.project_id
         JOIN public.construction_projects p ON p.id = c.project_id AND p.business_id = p_business_id
         WHERE v_include_construction AND c.business_id = p_business_id
           AND c.status IN ('issued', 'partially_paid') AND c.net_amount > c.paid_amount
           AND v.invoice_id IS NULL
        UNION ALL
        SELECT 'retention' FROM public.construction_projects p
         JOIN public.project_retention_ledger r ON r.project_id = p.id
         WHERE v_include_construction AND p.business_id = p_business_id AND p.status = 'closed'
         GROUP BY p.id
        HAVING GREATEST(
          COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'withheld'), 0)
          - COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'released'), 0), 0
        ) > 0
        UNION ALL
        SELECT 'purchase_orders' FROM public.construction_purchase_orders o
         JOIN public.construction_purchase_order_lines l ON l.po_id = o.id AND l.business_id = p_business_id
         LEFT JOIN po_received pr ON pr.po_line_id = l.id
         WHERE v_include_construction AND o.business_id = p_business_id
           AND o.project_id IS NOT NULL AND o.status = 'authorized'
           AND o.currency = v_base_currency AND l.expected_unit_price IS NOT NULL
           AND l.quantity_ordered > COALESCE(pr.quantity_received, 0)
           AND public.can_access_branch(p_business_id, o.branch_id)
      ) f
     GROUP BY f.source
  )
  SELECT COALESCE(jsonb_object_agg(source, row_count), '{}'::jsonb)
    INTO v_source_counts FROM counts;

  RETURN jsonb_build_object(
    'as_of_date', v_as_of_date,
    'base_currency', v_base_currency,
    'horizon_months', p_horizon_months,
    'opening_balance', v_opening_balance,
    'months', v_months,
    'source_counts', v_source_counts,
    'shortfall_months', v_shortfall_months,
    'average_monthly_payroll', v_average_monthly_payroll,
    'foreign_cash_account_count', v_foreign_cash_account_count,
    'construction_available', COALESCE(cardinality(public.construction_procurement_capabilities_for(p_business_id)), 0) > 0,
    'unpriced_purchase_order_lines', CASE WHEN v_include_construction THEN v_unpriced_po_count ELSE 0 END,
    'foreign_currency_purchase_order_lines', CASE WHEN v_include_construction THEN v_foreign_po_count ELSE 0 END,
    'unlinked_certificate_count', CASE WHEN v_include_construction THEN v_unlinked_certificate_count ELSE 0 END,
    'estimated_retention_projects', CASE WHEN v_include_construction THEN v_estimated_retention_count ELSE 0 END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_project_pnl(p_project_id uuid)
RETURNS TABLE(
  project_name text,
  client_name text,
  status text,
  contract_sum numeric,
  budget numeric,
  retention_pct numeric,
  boq_total numeric,
  total_po_value numeric,
  total_issued_value numeric,
  total_returned_value numeric,
  total_costs numeric,
  total_billed numeric,
  total_retention_withheld numeric,
  total_retention_released numeric,
  retention_balance numeric,
  total_paid numeric,
  cost_variance numeric,
  billing_pct numeric,
  completion_pct numeric,
  profit_margin numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_project public.construction_projects%ROWTYPE;
  v_boq_total numeric := 0;
  v_po_total numeric := 0;
  v_issued_total numeric := 0;
  v_returned_total numeric := 0;
  v_total_costs numeric := 0;
  v_total_billed numeric := 0;
  v_ret_withheld numeric := 0;
  v_ret_released numeric := 0;
  v_ret_balance numeric := 0;
  v_total_paid numeric := 0;
  v_cost_variance numeric := 0;
  v_billing_pct numeric := 0;
  v_completion_pct numeric := 0;
  v_profit_margin numeric := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'A project is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_project
    FROM public.construction_projects p
   WHERE p.id = p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002';
  END IF;

  IF cardinality(public.construction_procurement_capabilities_for(v_project.business_id)) = 0 THEN
    RAISE EXCEPTION 'Construction procurement access required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(SUM(l.total_value), 0)
    INTO v_boq_total
    FROM public.project_boq_lines l
   WHERE l.project_id = p_project_id;

  SELECT COALESCE(SUM(l.quantity_ordered * COALESCE(l.expected_unit_price, 0)), 0)
    INTO v_po_total
    FROM public.construction_purchase_orders o
    JOIN public.construction_purchase_order_lines l ON l.po_id = o.id
   WHERE o.project_id = p_project_id;

  SELECT COALESCE(SUM(i.total_cost_base), 0)
    INTO v_issued_total
    FROM public.construction_material_issues i
   WHERE i.project_id = p_project_id;

  SELECT COALESCE(SUM(r.total_cost_base), 0)
    INTO v_returned_total
    FROM public.construction_material_returns r
   WHERE r.project_id = p_project_id;

  v_total_costs := round(v_po_total - v_returned_total + v_issued_total, 2);

  SELECT COALESCE(SUM(v.net_amount), 0)
    INTO v_total_billed
    FROM public.project_valuations v
   WHERE v.project_id = p_project_id
     AND v.status = 'invoiced';

  SELECT COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'withheld'), 0),
         COALESCE(SUM(r.amount) FILTER (WHERE r.type = 'released'), 0)
    INTO v_ret_withheld, v_ret_released
    FROM public.project_retention_ledger r
    LEFT JOIN public.project_valuations rv ON rv.id = r.valuation_id
   WHERE r.project_id = p_project_id
     AND (r.valuation_id IS NULL OR rv.status IN ('submitted', 'invoiced'));

  v_ret_balance := round(v_ret_withheld - v_ret_released, 2);

  SELECT COALESCE(SUM(ip.amount), 0)
    INTO v_total_paid
    FROM public.v_active_invoice_payments ip
    JOIN public.invoices i ON i.id = ip.invoice_id
   WHERE i.business_id = v_project.business_id
     AND i.deleted_at IS NULL
     AND i.status <> 'void'
     AND EXISTS (
       SELECT 1
         FROM public.project_valuations v
        WHERE v.project_id = p_project_id
          AND v.status = 'invoiced'
          AND v.invoice_id = i.id
     );

  v_cost_variance := round(v_project.budget - v_total_costs, 2);

  IF v_project.contract_sum > 0 THEN
    v_billing_pct := round((v_total_billed / v_project.contract_sum) * 100, 2);
  ELSE
    v_billing_pct := 0;
  END IF;

  SELECT COALESCE((
    SELECT CASE
      WHEN COALESCE(SUM(b.total_value), 0) > 0 THEN
        round(SUM(b.total_value * COALESCE(vl.cumulative_pct, 0)) / SUM(b.total_value), 2)
      ELSE
        COALESCE(round(AVG(vl.cumulative_pct), 2), 0)
    END
      FROM (
        SELECT v.id
          FROM public.project_valuations v
         WHERE v.project_id = p_project_id
           AND v.status = 'invoiced'
         ORDER BY v.valuation_number DESC
         LIMIT 1
      ) latest_val
      LEFT JOIN public.project_boq_lines b ON b.project_id = p_project_id
      LEFT JOIN public.project_valuation_lines vl
        ON vl.valuation_id = latest_val.id AND vl.boq_line_id = b.id
     GROUP BY latest_val.id
  ), 0)
    INTO v_completion_pct;

  IF v_total_billed > 0 THEN
    v_profit_margin := round(((v_total_billed - v_total_costs) / v_total_billed) * 100, 2);
  ELSE
    v_profit_margin := 0;
  END IF;

  RETURN QUERY SELECT
    v_project.name,
    v_project.client_name,
    v_project.status,
    v_project.contract_sum::numeric,
    v_project.budget::numeric,
    v_project.retention_pct::numeric,
    round(v_boq_total, 2)::numeric,
    round(v_po_total, 2)::numeric,
    round(v_issued_total, 2)::numeric,
    round(v_returned_total, 2)::numeric,
    v_total_costs::numeric,
    round(v_total_billed, 2)::numeric,
    round(v_ret_withheld, 2)::numeric,
    round(v_ret_released, 2)::numeric,
    v_ret_balance::numeric,
    round(v_total_paid, 2)::numeric,
    v_cost_variance::numeric,
    v_billing_pct::numeric,
    v_completion_pct::numeric,
    v_profit_margin::numeric;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_portfolio_summary(p_business_id uuid)
RETURNS TABLE(
  total_projects bigint,
  active_projects bigint,
  total_contract_value numeric,
  total_billed numeric,
  total_paid numeric,
  total_costs numeric,
  total_retention_held numeric,
  outstanding_receivables numeric,
  avg_completion_pct numeric,
  projects_over_budget bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'A business is required.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(public.construction_procurement_capabilities_for(p_business_id)) = 0 THEN
    RAISE EXCEPTION 'Construction procurement access required.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH project_rows AS (
    SELECT
      p.id,
      p.status,
      p.contract_sum,
      p.budget,
      COALESCE((
        SELECT SUM(l.quantity_ordered * COALESCE(l.expected_unit_price, 0))
          FROM public.construction_purchase_orders o
          JOIN public.construction_purchase_order_lines l ON l.po_id = o.id
         WHERE o.project_id = p.id
      ), 0)
      + COALESCE((
        SELECT SUM(i.total_cost_base)
          FROM public.construction_material_issues i
         WHERE i.project_id = p.id
      ), 0)
      - COALESCE((
        SELECT SUM(r.total_cost_base)
          FROM public.construction_material_returns r
         WHERE r.project_id = p.id
      ), 0) AS net_cost,
      COALESCE((
        SELECT SUM(CASE WHEN r.type = 'withheld' THEN r.amount ELSE -r.amount END)
          FROM public.project_retention_ledger r
          LEFT JOIN public.project_valuations rv ON rv.id = r.valuation_id
         WHERE r.project_id = p.id
           AND (r.valuation_id IS NULL OR rv.status IN ('submitted', 'invoiced'))
      ), 0) AS retention_balance,
      COALESCE((
        SELECT CASE
          WHEN COALESCE(SUM(b.total_value), 0) > 0 THEN
            round(SUM(b.total_value * COALESCE(vl.cumulative_pct, 0)) / SUM(b.total_value), 2)
          ELSE
            COALESCE(round(AVG(vl.cumulative_pct), 2), 0)
        END
          FROM (
            SELECT v.id
              FROM public.project_valuations v
             WHERE v.project_id = p.id
               AND v.status = 'invoiced'
             ORDER BY v.valuation_number DESC
             LIMIT 1
          ) latest_val
          LEFT JOIN public.project_boq_lines b ON b.project_id = p.id
          LEFT JOIN public.project_valuation_lines vl
            ON vl.valuation_id = latest_val.id AND vl.boq_line_id = b.id
         GROUP BY latest_val.id
      ), 0) AS completion_pct
    FROM public.construction_projects p
    WHERE p.business_id = p_business_id
  ),
  billed AS (
    SELECT COALESCE(SUM(v.net_amount), 0) AS amount
      FROM public.project_valuations v
      JOIN public.construction_projects p ON p.id = v.project_id
     WHERE p.business_id = p_business_id
       AND v.status = 'invoiced'
  ),
  paid AS (
    SELECT COALESCE(SUM(ip.amount), 0) AS amount
      FROM public.v_active_invoice_payments ip
      JOIN public.invoices i ON i.id = ip.invoice_id
     WHERE i.business_id = p_business_id
       AND i.deleted_at IS NULL
       AND i.status <> 'void'
       AND EXISTS (
         SELECT 1
           FROM public.project_valuations v
           JOIN public.construction_projects p ON p.id = v.project_id
          WHERE p.business_id = p_business_id
            AND v.status = 'invoiced'
            AND v.invoice_id = i.id
       )
  )
  SELECT
    COUNT(pr.id)::bigint AS total_projects,
    COUNT(pr.id) FILTER (WHERE pr.status = 'active')::bigint AS active_projects,
    round(COALESCE(SUM(pr.contract_sum), 0), 2)::numeric AS total_contract_value,
    round((SELECT amount FROM billed), 2)::numeric AS total_billed,
    round((SELECT amount FROM paid), 2)::numeric AS total_paid,
    round(COALESCE(SUM(pr.net_cost), 0), 2)::numeric AS total_costs,
    round(COALESCE(SUM(pr.retention_balance), 0), 2)::numeric AS total_retention_held,
    round((SELECT amount FROM billed) - (SELECT amount FROM paid), 2)::numeric AS outstanding_receivables,
    round(COALESCE(AVG(pr.completion_pct) FILTER (WHERE pr.status = 'active'), 0), 2)::numeric AS avg_completion_pct,
    COUNT(pr.id) FILTER (WHERE pr.net_cost > pr.budget)::bigint AS projects_over_budget
  FROM project_rows pr;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_dashboard_metrics(
  p_business_id uuid,
  p_months integer
)
RETURNS TABLE(
  active_projects bigint,
  total_contract_value numeric,
  total_billed_this_period numeric,
  total_paid_this_period numeric,
  total_costs_this_period numeric,
  total_retention_held numeric,
  outstanding_receivables numeric,
  projects_over_budget bigint,
  avg_completion_pct numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_since date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'A business is required.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(public.construction_procurement_capabilities_for(p_business_id)) = 0 THEN
    RAISE EXCEPTION 'Construction procurement access required.' USING ERRCODE = '42501';
  END IF;

  IF p_months IS NOT NULL AND p_months > 0 THEN
    v_since := date_trunc('month', CURRENT_DATE - make_interval(months => p_months))::date;
  ELSE
    v_since := NULL;
  END IF;

  RETURN QUERY
  WITH project_rows AS (
    SELECT
      p.id,
      p.status,
      p.contract_sum,
      p.budget,
      COALESCE((
        SELECT SUM(l.quantity_ordered * COALESCE(l.expected_unit_price, 0))
          FROM public.construction_purchase_orders o
          JOIN public.construction_purchase_order_lines l ON l.po_id = o.id
         WHERE o.project_id = p.id
      ), 0)
      + COALESCE((
        SELECT SUM(i.total_cost_base)
          FROM public.construction_material_issues i
         WHERE i.project_id = p.id
      ), 0)
      - COALESCE((
        SELECT SUM(r.total_cost_base)
          FROM public.construction_material_returns r
         WHERE r.project_id = p.id
      ), 0) AS net_cost_all,
      COALESCE((
        SELECT SUM(CASE WHEN r.type = 'withheld' THEN r.amount ELSE -r.amount END)
          FROM public.project_retention_ledger r
          LEFT JOIN public.project_valuations rv ON rv.id = r.valuation_id
         WHERE r.project_id = p.id
           AND (r.valuation_id IS NULL OR rv.status IN ('submitted', 'invoiced'))
      ), 0) AS retention_balance,
      COALESCE((
        SELECT CASE
          WHEN COALESCE(SUM(b.total_value), 0) > 0 THEN
            round(SUM(b.total_value * COALESCE(vl.cumulative_pct, 0)) / SUM(b.total_value), 2)
          ELSE
            COALESCE(round(AVG(vl.cumulative_pct), 2), 0)
        END
          FROM (
            SELECT v.id
              FROM public.project_valuations v
             WHERE v.project_id = p.id
               AND v.status = 'invoiced'
             ORDER BY v.valuation_number DESC
             LIMIT 1
          ) latest_val
          LEFT JOIN public.project_boq_lines b ON b.project_id = p.id
          LEFT JOIN public.project_valuation_lines vl
            ON vl.valuation_id = latest_val.id AND vl.boq_line_id = b.id
         GROUP BY latest_val.id
      ), 0) AS completion_pct
    FROM public.construction_projects p
    WHERE p.business_id = p_business_id
  ),
  billed_all AS (
    SELECT COALESCE(SUM(v.net_amount), 0) AS amount
      FROM public.project_valuations v
      JOIN public.construction_projects p ON p.id = v.project_id
     WHERE p.business_id = p_business_id
       AND v.status = 'invoiced'
  ),
  billed_period AS (
    SELECT COALESCE(SUM(v.net_amount), 0) AS amount
      FROM public.project_valuations v
      JOIN public.construction_projects p ON p.id = v.project_id
     WHERE p.business_id = p_business_id
       AND v.status = 'invoiced'
       AND (v_since IS NULL OR v.valuation_date >= v_since)
  ),
  paid_all AS (
    SELECT COALESCE(SUM(ip.amount), 0) AS amount
      FROM public.v_active_invoice_payments ip
      JOIN public.invoices i ON i.id = ip.invoice_id
     WHERE i.business_id = p_business_id
       AND i.deleted_at IS NULL
       AND i.status <> 'void'
       AND EXISTS (
         SELECT 1
           FROM public.project_valuations v
           JOIN public.construction_projects p ON p.id = v.project_id
          WHERE p.business_id = p_business_id
            AND v.status = 'invoiced'
            AND v.invoice_id = i.id
       )
  ),
  paid_period AS (
    SELECT COALESCE(SUM(ip.amount), 0) AS amount
      FROM public.v_active_invoice_payments ip
      JOIN public.invoices i ON i.id = ip.invoice_id
     WHERE i.business_id = p_business_id
       AND i.deleted_at IS NULL
       AND i.status <> 'void'
       AND (v_since IS NULL OR ip.payment_date >= v_since)
       AND EXISTS (
         SELECT 1
           FROM public.project_valuations v
           JOIN public.construction_projects p ON p.id = v.project_id
          WHERE p.business_id = p_business_id
            AND v.status = 'invoiced'
            AND v.invoice_id = i.id
       )
  ),
  costs_period AS (
    SELECT
      COALESCE((
        SELECT SUM(l.quantity_ordered * COALESCE(l.expected_unit_price, 0))
          FROM public.construction_purchase_orders o
          JOIN public.construction_purchase_order_lines l ON l.po_id = o.id
          JOIN public.construction_projects p ON p.id = o.project_id
         WHERE p.business_id = p_business_id
           AND (v_since IS NULL OR o.created_at::date >= v_since)
      ), 0)
      + COALESCE((
        SELECT SUM(i.total_cost_base)
          FROM public.construction_material_issues i
          JOIN public.construction_projects p ON p.id = i.project_id
         WHERE p.business_id = p_business_id
           AND (v_since IS NULL OR i.issue_date >= v_since)
      ), 0)
      - COALESCE((
        SELECT SUM(r.total_cost_base)
          FROM public.construction_material_returns r
          JOIN public.construction_projects p ON p.id = r.project_id
         WHERE p.business_id = p_business_id
           AND (v_since IS NULL OR r.return_date >= v_since)
      ), 0) AS amount
  )
  SELECT
    COUNT(pr.id) FILTER (WHERE pr.status = 'active')::bigint AS active_projects,
    round(COALESCE(SUM(pr.contract_sum), 0), 2)::numeric AS total_contract_value,
    round((SELECT amount FROM billed_period), 2)::numeric AS total_billed_this_period,
    round((SELECT amount FROM paid_period), 2)::numeric AS total_paid_this_period,
    round((SELECT amount FROM costs_period), 2)::numeric AS total_costs_this_period,
    round(COALESCE(SUM(pr.retention_balance), 0), 2)::numeric AS total_retention_held,
    round((SELECT amount FROM billed_all) - (SELECT amount FROM paid_all), 2)::numeric AS outstanding_receivables,
    COUNT(pr.id) FILTER (WHERE pr.net_cost_all > pr.budget)::bigint AS projects_over_budget,
    round(COALESCE(AVG(pr.completion_pct) FILTER (WHERE pr.status = 'active'), 0), 2)::numeric AS avg_completion_pct
  FROM project_rows pr;
END;
$$;

-- Preserve the existing public RPC grants after CREATE OR REPLACE and make the
-- reader boundary explicit at the current signatures.
REVOKE ALL ON FUNCTION public.generate_cash_forecast(uuid, integer, integer, integer, numeric, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_cash_forecast(uuid, integer, integer, integer, numeric, boolean)
  TO authenticated;

REVOKE ALL ON FUNCTION public.get_dashboard_metrics(uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_dashboard_metrics(uuid, integer)
  TO authenticated;
