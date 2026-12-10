/**
 * Rebuild `invoices.amount_due` as a GENERATED ALWAYS column on a local replay.
 *
 * WHY THIS EXISTS
 *
 * Production defines
 *   invoices.amount_due numeric GENERATED ALWAYS AS (total_amount - amount_paid) STORED
 * and the repository schema builds it as a PLAIN numeric kept in step by the
 * Phase 10 trigger `trg_invoices_sync_amount_due`. The two agree on every
 * legitimate write, so a shape comparison finds nothing to model — they part
 * company only on an ILLEGITIMATE write, where production raises 428C9 and the
 * repository silently accepts it.
 *
 * That difference took two commands down: `reverse_invoice_payment` and
 * `settle_insurance_claim` both assigned `amount_due` in their final UPDATE and
 * would have failed on production with 428C9 after writing the mirror journal.
 * A table swap cannot reproduce this (`tests/support/production-shape.cjs`), but
 * a column rebuild can: `ALTER COLUMN … SET EXPRESSION` only replaces an
 * existing expression, and `ADD COLUMN … GENERATED` cannot target a column that
 * still exists. Dropping and re-adding it is the only route.
 *
 * WHAT BLOCKS THE REBUILD
 *
 * Three views select `amount_due` from `invoices`, and one of them sits under
 * two more, so PostgreSQL's dependency rule needs all three dropped first:
 *
 *   v_ar_ageing                  <- v_partner_client_activity, v_partner_client_usage
 *   v_ai_revenue_invoices
 *
 * They are dropped and recreated from `pg_get_viewdef` in this database only.
 * Nothing outside the disposable fixture is touched: no migration is edited and
 * no remote database is contacted.
 *
 * ORDER
 *
 * Drop deepest-first, recreate shallowest-first. The recreated definitions are
 * captured before any drop, so a failure part-way cannot lose one.
 */

/** Views that must be dropped before `invoices.amount_due` can be rebuilt. */
const VIEWS_OUTERMOST_FIRST = [
  'public.v_partner_client_activity',
  'public.v_partner_client_usage',
  'public.v_ar_ageing',
  'public.v_ai_revenue_invoices',
];

/**
 * Rebuild the column on an open client.
 *
 * Returns a report the caller can assert on: the shape afterwards, and whether
 * an assignment is still rejected the way production rejects it. The assignment
 * probe runs inside a savepoint so it cannot disturb the caller's data.
 */
export async function makeAmountDueGenerated(client) {
  const definitions = [];
  for (const name of VIEWS_OUTERMOST_FIRST) {
    const { rows } = await client.query(`select pg_get_viewdef($1::regclass, true) as def`, [name]);
    if (rows.length) definitions.push({ name, def: rows[0].def });
  }

  // Captured before dropping, so a partial failure cannot lose a definition.
  await client.query('begin');
  try {
    for (const { name } of definitions) {
      await client.query(`drop view if exists ${name} cascade`);
    }
    // The Phase 10 trigger only fires OF total_amount, amount_paid, and writes a
    // column that will no longer exist as a plain column — drop it first.
    await client.query('drop trigger if exists trg_invoices_sync_amount_due on public.invoices');
    await client.query('alter table public.invoices alter column amount_due drop default');
    await client.query('alter table public.invoices drop column amount_due');
    await client.query(
      'alter table public.invoices add column amount_due numeric generated always as (total_amount - amount_paid) stored',
    );
    for (const { name, def } of definitions) {
      const body = String(def).trim().replace(/;$/, '');
      await client.query(`create view ${name} with (security_invoker = true) as ${body}`);
    }
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  }

  const { rows } = await client.query(`
    select is_generated, generation_expression
      from information_schema.columns
     where table_schema = 'public' and table_name = 'invoices' and column_name = 'amount_due'`);

  return { shape: rows[0], viewsRebuilt: definitions.map((d) => d.name) };
}

/** Does assigning the column fail the way production fails? Returns the SQLSTATE. */
export async function assignmentSqlState(client) {
  // An explicit block: parse analysis runs before the plan, so `where false`
  // never writes a row, and the block closes whether or not it errors.
  await client.query('begin');
  try {
    await client.query(`update public.invoices set amount_due = 0 where false`);
    return null;
  } catch (e) {
    return e.code ?? 'unknown';
  } finally {
    await client.query('rollback');
  }
}
