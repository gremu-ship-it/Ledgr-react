/**
 * PR 1 — invoice-payment reversal-link guard and reader foundation.
 *
 * The fixture is entirely synthetic. It installs disposable baseline copies of
 * the five pre-PR reader bodies, then compares their role-bound output with
 * the refactored readers while every payment has a null reversal link. This is
 * a before/after behaviour proof, not merely a source-text assertion.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createDatabaseFixture } from './database.mjs';
import { DAY, identities, seedFixture } from './fixtures';
import { Blocked, ObservedFailure, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('invoice-payment-reversal-reader-foundation');
const MIGRATION = 'supabase/migrations/20270203000000_guard_invoice_payment_reversal_readers.sql';
const LAYER = 'real disposable PostgreSQL 17 full migration replay; synthetic tenants; authenticated and service-role boundary probes; no production data';
const meta = (id: string, expected: string) => ({
  id,
  expected,
  source: MIGRATION,
  remediation: 'S3-PR1',
  layer: LAYER,
  productionVerificationRequired: false,
});

type QueryResult = { rows: Record<string, unknown>[] };
type Client = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> };
type DatabaseFixture = Awaited<ReturnType<typeof createDatabaseFixture>>;
type Organizations = Awaited<ReturnType<typeof seedFixture>>;
type ReaderFixture = {
  projectId: string;
  valuationInvoiceId: string;
  ordinaryPaymentId: string;
  posPaymentId: string;
  reversalJournalId: string;
  crossBusinessReversalJournalId: string;
};
type ReadyState = {
  database: DatabaseFixture;
  organizations: Organizations;
  fixture: ReaderFixture;
};

const OWNER = identities.A_owner.id;
let db: DatabaseFixture | undefined;
let state: ReadyState | undefined;
let setupError = '';

function sourceFunction(path: string, declaration: string): string {
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf(declaration);
  if (start < 0) throw new Error(`Missing source declaration: ${declaration}`);
  const end = source.indexOf('$$;', start);
  if (end < 0) throw new Error(`Missing function terminator: ${declaration}`);
  return source.slice(start, end + 3);
}

async function installBaselineReaders(client: Client): Promise<void> {
  const aiSource = readFileSync('supabase/migrations/20261008000000_p5e_ai_branch_context.sql', 'utf8');
  const viewStartMarker = 'create view public.v_ai_kpis with (security_invoker = true) as\n';
  const viewStart = aiSource.indexOf(viewStartMarker);
  const viewEnd = aiSource.indexOf(';\n\n-- For simplicity, recreate other views', viewStart);
  if (viewStart < 0 || viewEnd < 0) throw new Error('Unable to locate the pre-PR v_ai_kpis definition.');
  const prePrViewBody = aiSource.slice(viewStart + viewStartMarker.length, viewEnd);

  const baselineView = `
    CREATE OR REPLACE VIEW public.r13_baseline_v_ai_kpis
    WITH (security_invoker = true)
    AS
    ${prePrViewBody};
    REVOKE ALL ON TABLE public.r13_baseline_v_ai_kpis FROM PUBLIC, anon;
    GRANT SELECT ON TABLE public.r13_baseline_v_ai_kpis TO authenticated;
  `;
  await client.query(baselineView);

  const readers: Array<{ path: string; oldName: string; baselineName: string; signature: string }> = [
    {
      path: 'supabase/migrations/20261126000000_cash_flow_forecasting.sql',
      oldName: 'generate_cash_forecast(',
      baselineName: 'r13_baseline_generate_cash_forecast(',
      signature: 'uuid, integer, integer, integer, numeric, boolean',
    },
    {
      path: 'supabase/migrations/20261101000000_construction_project_reporting.sql',
      oldName: 'get_project_pnl(',
      baselineName: 'r13_baseline_get_project_pnl(',
      signature: 'uuid',
    },
    {
      path: 'supabase/migrations/20261101000000_construction_project_reporting.sql',
      oldName: 'get_portfolio_summary(',
      baselineName: 'r13_baseline_get_portfolio_summary(',
      signature: 'uuid',
    },
    {
      path: 'supabase/migrations/20261208000000_fix_r13_behavior_gaps.sql',
      oldName: 'get_dashboard_metrics(',
      baselineName: 'r13_baseline_get_dashboard_metrics(',
      signature: 'uuid, integer',
    },
  ];

  for (const reader of readers) {
    const source = sourceFunction(
      reader.path,
      `CREATE OR REPLACE FUNCTION public.${reader.oldName}`,
    );
    const baseline = source.replace(
      `CREATE OR REPLACE FUNCTION public.${reader.oldName}`,
      `CREATE OR REPLACE FUNCTION public.${reader.baselineName}`,
    );
    await client.query(`${baseline}
REVOKE ALL ON FUNCTION public.${reader.baselineName.slice(0, -1)}(${reader.signature}) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.${reader.baselineName.slice(0, -1)}(${reader.signature}) TO authenticated;`);
  }
}

async function asCommitted(
  database: DatabaseFixture,
  uid: string,
  fn: (client: Client) => Promise<void>,
): Promise<void> {
  await database.commitAsRole('authenticated', uid, async (client: Client) => {
    await fn(client);
    return { rows: [] };
  });
}

async function createInvoiceAndPayment(
  client: Client,
  organizations: Organizations,
  params: { invoiceNumber: string; pos: boolean },
): Promise<string> {
  const invoice = await client.query(
    `INSERT INTO public.invoices (
       business_id, contact_id, branch_id, invoice_number, invoice_type, status,
       issue_date, due_date, currency, exchange_rate, subtotal, taxable_amount,
       vat_amount, wht_amount, discount_amount, discount_percent, total_amount,
       amount_paid, rate_is_stale, pos_shift_id
     ) VALUES (
       $1,$2,$3,$4,'invoice','paid',$5,$5,'MWK',1,100,100,0,0,0,0,100,100,false,$6
     ) RETURNING id`,
    [
      organizations.A.business,
      organizations.A.customer,
      organizations.A.branch,
      params.invoiceNumber,
      DAY,
      params.pos ? organizations.A.shift : null,
    ],
  );
  const invoiceId = String(invoice.rows[0].id);
  const payment = await client.query(
    `INSERT INTO public.invoice_payments (
       business_id, invoice_id, amount, currency, exchange_rate, payment_date,
       payment_method, rate_is_stale
     ) VALUES ($1,$2,100,'MWK',1,$3,'cash',false)
     RETURNING id`,
    [organizations.A.business, invoiceId, DAY],
  );
  return String(payment.rows[0].id);
}

async function setupReaderFixture(database: DatabaseFixture, organizations: Organizations): Promise<ReaderFixture> {
  await database.client.query(
    `UPDATE public.businesses
        SET operating_models = ARRAY['CONSTRUCTION','RETAIL']::text[],
            plan_tier = 'enterprise',
            plan_expires_at = '2099-01-01'
      WHERE id = $1`,
    [organizations.A.business],
  );
  await database.commitAsRole(
    'authenticated',
    OWNER,
    'SELECT public.provision_construction_defaults($1,$2)',
    [organizations.A.business, OWNER],
  );

  let projectId = '';
  let valuationInvoiceId = '';
  await asCommitted(database, OWNER, async (client) => {
    await client.query('SELECT public.provision_construction_coa_accounts($1)', [organizations.A.business]);
    const project = await client.query(
      `SELECT * FROM public.create_project(
         $1,'R13 reader foundation project','R13 synthetic client',1000,10,800,$2,$2
       )`,
      [organizations.A.business, DAY],
    );
    projectId = String(project.rows[0].id);

    const boq = await client.query(
      `SELECT * FROM public.create_boq_line($1,'1.0','R13 synthetic work',1,'each',1000,1)`,
      [projectId],
    );
    const boqId = String(boq.rows[0].id);
    await client.query(
      "SELECT public.transition_project_status($1,'active','R13 synthetic reader fixture')",
      [projectId],
    );
    const valuation = await client.query(
      `SELECT public.create_valuation($1,$2,$2,$2,$3::jsonb,'R13 reader valuation') AS result`,
      [projectId, DAY, JSON.stringify([{ boq_line_id: boqId, cumulative_pct: 50, notes: null }])],
    );
    const valuationId = String(
      (valuation.rows[0].result as { valuation: { id: string } }).valuation.id,
    );
    await client.query('SELECT public.submit_valuation($1)', [valuationId]);
    const invoiced = await client.query(
      'SELECT public.generate_invoice_from_valuation($1) AS result',
      [valuationId],
    );
    valuationInvoiceId = String(
      (invoiced.rows[0].result as { invoice: { id: string } }).invoice.id,
    );
  });

  // The construction reporting readers must actually see an active payment.
  // This is intentionally direct setup under the disposable fixture owner; all
  // application probes below run through an authenticated role transaction.
  await database.client.query(
    `INSERT INTO public.invoice_payments (
       business_id, invoice_id, amount, currency, exchange_rate, payment_date,
       payment_method, rate_is_stale
     ) VALUES ($1,$2,125,'MWK',1,$3,'bank_transfer',false)`,
    [organizations.A.business, valuationInvoiceId, DAY],
  );

  const ordinaryPaymentId = await createInvoiceAndPayment(database.client, organizations, {
    invoiceNumber: 'R13-IPR-NONPOS',
    pos: false,
  });
  const posPaymentId = await createInvoiceAndPayment(database.client, organizations, {
    invoiceNumber: 'R13-IPR-POS',
    pos: true,
  });
  const reversalJournal = await database.client.query(
    `INSERT INTO public.journal_entries (
       business_id, branch_id, entry_number, entry_date, description,
       currency, exchange_rate, status
     ) VALUES ($1,$2,'R13-IPR-REVERSAL',$3,'R13 synthetic reversal journal','MWK',1,'draft')
     RETURNING id`,
    [organizations.A.business, organizations.A.branch, DAY],
  );
  const crossBusinessReversalJournal = await database.client.query(
    `INSERT INTO public.journal_entries (
       business_id, branch_id, entry_number, entry_date, description,
       currency, exchange_rate, status
     ) VALUES ($1,$2,'R13-IPR-CROSS-BUSINESS',$3,'R13 synthetic foreign reversal journal','MWK',1,'draft')
     RETURNING id`,
    [organizations.B.business, organizations.B.branch, DAY],
  );

  // Test-only representation of a later public command: it owns the private
  // bridge call while an authenticated browser role never receives bridge or
  // marker-table privileges itself.
  await database.client.query(`
    CREATE OR REPLACE FUNCTION public.r13_authorized_invoice_payment_reversal_command(
      p_invoice_payment_id uuid,
      p_reversal_journal_entry_id uuid
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
      PERFORM ledgr_private.run_trusted_invoice_payment_reversal_command(
        p_invoice_payment_id,
        p_reversal_journal_entry_id,
        transaction_timestamp()
      );
    END;
    $$;
    REVOKE ALL ON FUNCTION public.r13_authorized_invoice_payment_reversal_command(uuid, uuid)
      FROM PUBLIC, anon, service_role;
    GRANT EXECUTE ON FUNCTION public.r13_authorized_invoice_payment_reversal_command(uuid, uuid)
      TO authenticated;
  `);

  return {
    projectId,
    valuationInvoiceId,
    ordinaryPaymentId,
    posPaymentId,
    reversalJournalId: String(reversalJournal.rows[0].id),
    crossBusinessReversalJournalId: String(crossBusinessReversalJournal.rows[0].id),
  };
}

function ready(): ReadyState {
  if (!db || !state) {
    throw new Blocked(`Local migration replay/fixture unavailable: ${setupError || 'database not initialized'}`);
  }
  return state;
}

async function readerOutput(prefix: 'r13_baseline_' | ''): Promise<Record<string, unknown>> {
  const { database, organizations, fixture } = ready();
  const name = (base: string) => `public.${prefix}${base}`;
  let stage = 'v_ai_kpis';
  // The historical AI KPI view composes older security-invoker helper views
  // that lack a direct authenticated grant in the disposable fixture. Set the
  // same synthetic JWT identity but retain the fixture owner solely for this
  // before/after SQL-body comparison. The active-payment view itself is probed
  // below as authenticated, so its invoker/RLS boundary remains covered.
  await database.client.query('BEGIN');
  try {
    await database.client.query(
      "SELECT set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)",
      [OWNER],
    );
    const client = database.client as Client;
    const aiKpis = await client.query(
      `SELECT to_jsonb(k) AS value
         FROM ${name('v_ai_kpis')} k
        WHERE k.business_id=$1
        ORDER BY k.branch_id NULLS FIRST`,
      [organizations.A.business],
    );
    stage = 'generate_cash_forecast';
    const forecast = await client.query(
      `SELECT ${name('generate_cash_forecast')}($1,3,0,0,0,false) AS value`,
      [organizations.A.business],
    );
    stage = 'get_project_pnl';
    const pnl = await client.query(
      `SELECT to_jsonb(x) AS value FROM ${name('get_project_pnl')}($1) x`,
      [fixture.projectId],
    );
    stage = 'get_portfolio_summary';
    const portfolio = await client.query(
      `SELECT to_jsonb(x) AS value FROM ${name('get_portfolio_summary')}($1) x`,
      [organizations.A.business],
    );
    stage = 'get_dashboard_metrics';
    const dashboard = await client.query(
      `SELECT to_jsonb(x) AS value FROM ${name('get_dashboard_metrics')}($1,12) x`,
      [organizations.A.business],
    );
    await database.client.query('COMMIT');
    return {
      aiKpis: aiKpis.rows.map((row) => row.value),
      forecast: forecast.rows[0].value,
      pnl: pnl.rows[0].value,
      portfolio: portfolio.rows[0].value,
      dashboard: dashboard.rows[0].value,
    };
  } catch (error) {
    await database.client.query('ROLLBACK');
    const code = (error as { code?: string }).code ?? 'unknown';
    throw new ObservedFailure(`Reader comparison ${prefix || 'refactored'}${stage} raised SQLSTATE ${code}.`);
  }
}

beforeAll(async () => {
  try {
    db = await createDatabaseFixture();
    const organizations = await seedFixture(db.client);
    await installBaselineReaders(db.client);
    state = {
      database: db,
      organizations,
      fixture: await setupReaderFixture(db, organizations),
    };
  } catch (error) {
    setupError = safeError(error);
  }
});

afterAll(async () => {
  await db?.cleanup();
});

test(
  meta(
    'IPR.FIELDS-AND-READER-SCOPE',
    'The payment reversal fields, same-business private bridge, security-invoker active-payment view, and only the five approved non-POS readers are present',
  ),
  async () => {
    ready();
    const columns = await db!.client.query(
      `SELECT column_name, data_type
         FROM information_schema.columns
        WHERE table_schema='public'
          AND table_name='invoice_payments'
          AND column_name IN ('reversal_journal_entry_id','reversed_at')
        ORDER BY column_name`,
    );
    expect(columns.rows).toEqual([
      { column_name: 'reversal_journal_entry_id', data_type: 'uuid' },
      { column_name: 'reversed_at', data_type: 'timestamp with time zone' },
    ]);

    const viewOptions = await db!.client.query(
      "SELECT reloptions FROM pg_class WHERE oid='public.v_active_invoice_payments'::regclass",
    );
    expect(viewOptions.rows[0].reloptions).toContain('security_invoker=true');

    const privateFunctions = await db!.client.query(`
      SELECT n.nspname AS schema_name, p.proname
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE p.proname IN (
        '_ledgr_guard_invoice_payment_reversal_link',
        '_ledgr_refuse_pos_invoice_payment_reversal_link',
        'run_trusted_invoice_payment_reversal_command'
      )
      ORDER BY p.proname
    `);
    expect(privateFunctions.rows).toEqual([
      { schema_name: 'ledgr_private', proname: '_ledgr_guard_invoice_payment_reversal_link' },
      { schema_name: 'ledgr_private', proname: '_ledgr_refuse_pos_invoice_payment_reversal_link' },
      { schema_name: 'ledgr_private', proname: 'run_trusted_invoice_payment_reversal_command' },
    ]);

    const readerDefinitions = await db!.client.query(`
      SELECT object_name, definition
      FROM (
        SELECT 'v_ai_kpis'::text AS object_name,
               pg_get_viewdef('public.v_ai_kpis'::regclass, true) AS definition
        UNION ALL
        SELECT p.oid::regprocedure::text, p.prosrc
        FROM pg_proc p
        WHERE p.oid IN (
          'public.generate_cash_forecast(uuid,integer,integer,integer,numeric,boolean)'::regprocedure,
          'public.get_dashboard_metrics(uuid,integer)'::regprocedure,
          'public.get_portfolio_summary(uuid)'::regprocedure,
          'public.get_project_pnl(uuid)'::regprocedure
        )
      ) reader
      ORDER BY object_name
    `);
    expect(readerDefinitions.rows).toHaveLength(5);
    for (const row of readerDefinitions.rows) {
      expect(String(row.definition)).toContain('v_active_invoice_payments');
    }

    const posDefinitions = await db!.client.query(`
      SELECT p.proname, p.prosrc
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public'
        AND p.proname IN (
          'close_pos_shift_command',
          'get_pos_owner_analytics',
          'get_pos_shift_report',
          'get_pos_shift_report_details'
        )
      ORDER BY p.proname
    `);
    expect(posDefinitions.rows.map((row: { proname: string }) => row.proname)).toEqual([
      'close_pos_shift_command',
      'get_pos_owner_analytics',
      'get_pos_shift_report',
      'get_pos_shift_report_details',
    ]);
    for (const row of posDefinitions.rows) {
      expect(String(row.prosrc)).not.toContain('v_active_invoice_payments');
      expect(String(row.prosrc)).not.toContain('reversal_journal_entry_id');
    }
  },
);

test(
  meta(
    'IPR.READERS-NO-LINK-BEHAVIOUR',
    'Every changed reader returns byte-for-byte equivalent structured output to its pre-PR body on a synthetic dataset whose invoice payments have no reversal link',
  ),
  async () => {
    ready();
    const links = await db!.client.query(
      `SELECT count(*)::int AS linked
         FROM public.invoice_payments
        WHERE reversal_journal_entry_id IS NOT NULL OR reversed_at IS NOT NULL`,
    );
    expect(Number(links.rows[0].linked)).toBe(0);

    const before = await readerOutput('r13_baseline_');
    const after = await readerOutput('');
    expect(after).toEqual(before);

    // The seeded construction invoice payment is visible to all three project
    // reports; this avoids proving equality only on all-zero payment data.
    expect(Number((after.pnl as { total_paid: number }).total_paid)).toBe(125);
    expect(Number((after.portfolio as { total_paid: number }).total_paid)).toBe(125);
    expect(Number((after.dashboard as { total_paid_this_period: number }).total_paid_this_period)).toBe(125);
  },
);

test(
  meta(
    'IPR.AUTHORITY-DIRECT-DML-DENIED',
    'Neither authenticated nor service-role direct DML can assign or clear a payment reversal link, and the private bridge is not client-callable',
  ),
  async () => {
    const { database, fixture } = ready();
    await expect(
      database.asRole(
        'authenticated',
        OWNER,
        `UPDATE public.invoice_payments
            SET reversal_journal_entry_id=$2, reversed_at=transaction_timestamp()
          WHERE id=$1`,
        [fixture.ordinaryPaymentId, fixture.reversalJournalId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      database.asRole(
        'service_role',
        null,
        `UPDATE public.invoice_payments
            SET reversal_journal_entry_id=$2, reversed_at=transaction_timestamp()
          WHERE id=$1`,
        [fixture.ordinaryPaymentId, fixture.reversalJournalId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      database.asRole(
        'authenticated',
        OWNER,
        'SELECT ledgr_private.run_trusted_invoice_payment_reversal_command($1,$2,transaction_timestamp())',
        [fixture.ordinaryPaymentId, fixture.reversalJournalId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    const row = await database.client.query(
      'SELECT reversal_journal_entry_id, reversed_at FROM public.invoice_payments WHERE id=$1',
      [fixture.ordinaryPaymentId],
    );
    expect(row.rows[0]).toEqual({ reversal_journal_entry_id: null, reversed_at: null });
  },
);

test(
  meta(
    'IPR.AUTHORITY-TRUSTED-COMMAND-PATH',
    'A future authorised command can set both reversal fields atomically through the private bridge, clears its marker, and removes that payment from the active view',
  ),
  async () => {
    const { database, organizations, fixture } = ready();
    await expect(
      database.commitAsRole(
        'authenticated',
        OWNER,
        'SELECT public.r13_authorized_invoice_payment_reversal_command($1,$2)',
        [fixture.ordinaryPaymentId, fixture.crossBusinessReversalJournalId],
      ),
    ).rejects.toMatchObject({ code: '22023' });
    const unchanged = await database.client.query(
      'SELECT reversal_journal_entry_id, reversed_at FROM public.invoice_payments WHERE id=$1',
      [fixture.ordinaryPaymentId],
    );
    expect(unchanged.rows[0]).toEqual({ reversal_journal_entry_id: null, reversed_at: null });

    await database.commitAsRole(
      'authenticated',
      OWNER,
      'SELECT public.r13_authorized_invoice_payment_reversal_command($1,$2)',
      [fixture.ordinaryPaymentId, fixture.reversalJournalId],
    );

    const row = await database.client.query(
      `SELECT reversal_journal_entry_id, reversed_at
         FROM public.invoice_payments
        WHERE id=$1`,
      [fixture.ordinaryPaymentId],
    );
    expect(String(row.rows[0].reversal_journal_entry_id)).toBe(fixture.reversalJournalId);
    expect(row.rows[0].reversed_at).not.toBeNull();

    const active = await database.asRole(
      'authenticated',
      OWNER,
      'SELECT id FROM public.v_active_invoice_payments WHERE business_id=$1 AND id=$2',
      [organizations.A.business, fixture.ordinaryPaymentId],
    );
    expect(active.rows).toEqual([]);

    const marker = await database.client.query(
      'SELECT count(*)::int AS count FROM ledgr_private.invoice_payment_reversal_context',
    );
    expect(Number(marker.rows[0].count)).toBe(0);

    await expect(
      database.asRole(
        'service_role',
        null,
        `UPDATE public.invoice_payments
            SET reversal_journal_entry_id=NULL, reversed_at=NULL
          WHERE id=$1`,
        [fixture.ordinaryPaymentId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  },
);

test(
  meta(
    'IPR.POS-LINK-REFUSED',
    'The trusted non-POS bridge cannot attach a reversal link to a POS invoice payment and leaves no link or private marker behind',
  ),
  async () => {
    const { database, fixture } = ready();
    await expect(
      database.commitAsRole(
        'authenticated',
        OWNER,
        'SELECT public.r13_authorized_invoice_payment_reversal_command($1,$2)',
        [fixture.posPaymentId, fixture.reversalJournalId],
      ),
    ).rejects.toMatchObject({ code: '22023' });

    const row = await database.client.query(
      'SELECT reversal_journal_entry_id, reversed_at FROM public.invoice_payments WHERE id=$1',
      [fixture.posPaymentId],
    );
    expect(row.rows[0]).toEqual({ reversal_journal_entry_id: null, reversed_at: null });
    const marker = await database.client.query(
      'SELECT count(*)::int AS count FROM ledgr_private.invoice_payment_reversal_context',
    );
    expect(Number(marker.rows[0].count)).toBe(0);
  },
);
