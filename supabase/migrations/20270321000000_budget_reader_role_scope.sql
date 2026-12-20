-- TARGET 1C — payroll_manager is a payroll-only UI role, not a budget reader.
-- Keep the shared financial-read helper unchanged: other financial tables use
-- its broader role set for separate workflows. This table-specific exception
-- closes the direct PostgREST SELECT path while preserving the existing
-- tenant, parent-budget, platform-admin and branch checks.

CREATE OR REPLACE FUNCTION public.can_read_budget_data(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.can_read_financial_data(p_business_id)
    AND (
      public.is_platform_admin(auth.uid())
      OR NOT EXISTS (
        SELECT 1
        FROM public.business_users bu
        WHERE bu.business_id = p_business_id
          AND bu.user_id = auth.uid()
          AND bu.is_active IS TRUE
          AND bu.role::text = 'payroll_manager'
      )
    );
$$;

COMMENT ON FUNCTION public.can_read_budget_data(uuid) IS
  'Budget-only financial read authority: uses can_read_financial_data without changing its shared role set, except that an active payroll_manager cannot SELECT budgets or budget_lines. The platform-admin override is retained.';

REVOKE ALL ON FUNCTION public.can_read_budget_data(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_budget_data(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS budgets_financial_read ON public.budgets;
CREATE POLICY budgets_financial_read
  ON public.budgets FOR SELECT TO authenticated
  USING (public.can_read_budget_data(business_id));

DROP POLICY IF EXISTS budget_lines_financial_read ON public.budget_lines;
CREATE POLICY budget_lines_financial_read
  ON public.budget_lines FOR SELECT TO authenticated
  USING (
    public.can_read_budget_data(business_id)
    AND EXISTS (
      SELECT 1 FROM public.budgets b
      WHERE b.id = budget_lines.budget_id
        AND b.business_id = budget_lines.business_id
    )
    AND (
      public.is_platform_admin(auth.uid())
      OR public.can_access_branch(business_id, branch_id)
    )
  );
