/**
 * Rebuild the columns production generates as GENERATED ALWAYS columns on a
 * local replay, so a fixture can be shaped like production instead of like the
 * repository.
 *
 * Two are covered, both with the same history: the repository builds them as
 * plain numerics and production generates them.
 *
 *   invoices.amount_due            (total_amount - amount_paid)
 *   fixed_assets.net_book_value    (acquisition_cost - accumulated_depreciation)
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
 * Historical definitions of `reverse_invoice_payment` and
 * `settle_insurance_claim` assigned `amount_due` and would have failed on
 * production with 428C9. The effective definitions now leave the generated
 * value to PostgreSQL (`20270318000000` corrects the settlement RPC after a
 * later redefinition reintroduced the assignment). A table swap cannot
 * reproduce this (`tests/support/production-shape.cjs`), but a column rebuild
 * can: `ALTER COLUMN … SET EXPRESSION` only replaces an existing expression,
 * and `ADD COLUMN … GENERATED` cannot target a column that still exists.
 * Dropping and re-adding it is the only route.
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

/** Views that must be dropped before `fixed_assets.net_book_value` can be rebuilt. */
const NET_BOOK_VALUE_VIEWS = ['public.v_asset_register'];

/**
 * Rebuild `fixed_assets.net_book_value` as GENERATED ALWAYS.
 *
 * Production defines:
 *   fixed_assets.net_book_value numeric GENERATED ALWAYS
 *     AS (acquisition_cost - accumulated_depreciation) STORED
 * and `depreciable_amount` the same way over (acquisition_cost - residual_value).
 * The repository builds both as plain numerics, so a client that sends
 * `net_book_value` in an INSERT or UPDATE payload is accepted locally and raises
 * `428C9: cannot insert a non-DEFAULT value into column "net_book_value"` on
 * production — after the row has already been validated, so the whole statement
 * fails and nothing is written.
 *
 * One view depends on the column — `public.v_asset_register`, which projects
 * `net_book_value` with a fallback — so the same drop/recreate-from-
 * pg_get_viewdef treatment is needed, in this database only. Unlike
 * `invoices.amount_due` there is no trigger to remove: nothing keeps
 * `net_book_value` in step on the repository shape either.
 */
export async function makeNetBookValueGenerated(client) {
  const definitions = [];
  for (const name of NET_BOOK_VALUE_VIEWS) {
    const { rows } = await client.query(`select pg_get_viewdef($1::regclass, true) as def`, [name]);
    if (rows.length) definitions.push({ name, def: rows[0].def });
  }

  await client.query('begin');
  try {
    for (const { name } of definitions) {
      await client.query(`drop view if exists ${name} cascade`);
    }
    await client.query('alter table public.fixed_assets alter column net_book_value drop default');
    await client.query('alter table public.fixed_assets drop column net_book_value');
    await client.query(
      'alter table public.fixed_assets add column net_book_value numeric generated always as '
      + '(acquisition_cost - accumulated_depreciation) stored',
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
  return {
    shape: await generatedShape(client, 'fixed_assets', 'net_book_value'),
    viewsRebuilt: definitions.map((d) => d.name),
  };
}

/** Read one column's generation shape from information_schema. */
export async function generatedShape(client, table, column) {
  const { rows } = await client.query(`
    select is_generated, generation_expression
      from information_schema.columns
     where table_schema = 'public' and table_name = $1 and column_name = $2`, [table, column]);
  return rows[0];
}

/**
 * Does assigning exactly this column fail the way production fails?
 * Returns the SQLSTATE, or null if the statement was accepted.
 *
 * `where false` keeps it to parse analysis: the column is resolved and the
 * 428C9 is raised before any row is touched, and the block is rolled back
 * whether or not it errored.
 */
export async function columnAssignmentSqlState(client, table, column) {
  await client.query('begin');
  try {
    await client.query(`update public.${table} set ${column} = 0 where false`);
    return null;
  } catch (e) {
    return e.code ?? 'unknown';
  } finally {
    await client.query('rollback');
  }
}
