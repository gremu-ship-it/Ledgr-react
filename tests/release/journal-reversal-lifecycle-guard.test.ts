/**
 * Real PostgreSQL evidence for the document-lifecycle reversal guard.
 *
 * Every probe uses only synthetic data and rolls its mutations back. The
 * non-transactional detector sequence is intentional: it proves a refused
 * generic reversal did not even reach journal INSERT/UPDATE/DELETE triggers.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { enableRetailModel, identities, saleFixture, seedFixture } from './fixtures';
import { Blocked, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('journal-reversal-lifecycle-guard');
const LAYER = 'real disposable PostgreSQL17 full migration replay; synthetic documents; authenticated role-bound calls; non-transactional journal-write detector';
const LIFECYCLE_REFUSAL_MESSAGE =
  'This journal is controlled by an invoice or supplier bill and cannot be reversed on its own. ' +
  'For a POS sale, use POS Void or Refund. For a non-POS invoice or supplier bill, ' +
  'the safe atomic document-void or payment-reversal action is not available yet.';
const meta = (id: string, expected: string, source: string) => ({
  id,
  expected,
  source,
  remediation: 'R13',
  layer: LAYER,
});

type QueryClient = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

type LifecycleWriteState = {
  journalEntries: number;
  journalLines: number;
  invoices: number;
  invoicePayments: number;
  expenses: number;
  expensePayments: number;
  stockMovements: number;
  inventoryBalances: number;
  auditLog: number;
  journalEntriesDigest: string;
  journalLinesDigest: string;
  invoicesDigest: string;
  invoicePaymentsDigest: string;
  expensesDigest: string;
  expensePaymentsDigest: string;
  stockMovementsDigest: string;
  inventoryBalancesDigest: string;
  auditLogDigest: string;
};

type ReversalFixture = {
  manual: string;
  invoiceIssuance: string;
  invoiceReceipt: string;
  invoiceCogs: string;
  invoiceHeaderLinked: string;
  invoicePostingKeyLinked: string;
  invoicePostingKeyPrefixed: string;
  supplierBill: string;
  supplierPayment: string;
  supplierHeaderLinked: string;
  supplierPostingKeyLinked: string;
  supplierPostingKeyPrefixed: string;
  writeState: LifecycleWriteState;
};

type DatabaseFixture = Awaited<ReturnType<typeof createDatabaseFixture>>;
type Organizations = Awaited<ReturnType<typeof seedFixture>>;
type LifecycleGuardState = {
  database: DatabaseFixture;
  organizations: Organizations;
  reversalFixture: ReversalFixture;
};

let db: DatabaseFixture | undefined;
let state: LifecycleGuardState | undefined;
let replayError = '';
let setupError = '';

async function createAccount(client: QueryClient, businessId: string, code: string, name: string, accountType: string, normalBalance: string): Promise<string> {
  const result = await client.query(
    `INSERT INTO public.accounts (
       business_id, code, name, account_type, normal_balance, currency,
       opening_balance, is_bank_account, is_group, is_system
     ) VALUES ($1,$2,$3,$4,$5,'MWK',0,false,false,false)
     RETURNING id`,
    [businessId, code, name, accountType, normalBalance],
  );
  return String(result.rows[0].id);
}

async function createBalancedJournal(
  client: QueryClient,
  params: {
    businessId: string;
    branchId: string;
    debitAccountId: string;
    creditAccountId: string;
    entryNumber: string;
    sourceType?: string | null;
    sourceId?: string | null;
    postingKey?: string | null;
  },
): Promise<string> {
  const entry = await client.query(
    `INSERT INTO public.journal_entries (
       business_id, branch_id, entry_number, entry_date, description,
       source_type, source_id, posting_key, currency, exchange_rate, status
     ) VALUES ($1,$2,$3,current_date,'R13 reversal-guard synthetic journal',$4,$5,$6,'MWK',1,'posted')
     RETURNING id`,
    [
      params.businessId,
      params.branchId,
      params.entryNumber,
      params.sourceType ?? null,
      params.sourceId ?? null,
      params.postingKey ?? null,
    ],
  );
  const entryId = String(entry.rows[0].id);
  await client.query(
    `INSERT INTO public.journal_lines (
       business_id, journal_entry_id, line_number, account_id, description,
       is_debit, amount, amount_base, currency, exchange_rate,
       branch_id, rate_is_stale, reconciled, tax_amount
     ) VALUES
       ($1,$2,1,$3,'R13 reversal-guard debit',true,100,100,'MWK',1,$4,false,false,0),
       ($1,$2,2,$5,'R13 reversal-guard credit',false,100,100,'MWK',1,$4,false,false,0)`,
    [params.businessId, entryId, params.debitAccountId, params.branchId, params.creditAccountId],
  );
  return entryId;
}

async function lifecycleWriteState(client: QueryClient, businessId: string): Promise<LifecycleWriteState> {
  // Counts catch inserted/deleted rows; ordered JSON fingerprints also catch an
  // in-place source/payment/stock/audit update. The fixture is synthetic, and
  // the digest stays inside disposable PostgreSQL evidence rather than a repo
  // artifact containing business data.
  const result = await client.query(
    `SELECT
       (SELECT count(*)::int FROM public.journal_entries WHERE business_id=$1) AS journal_entries,
       (SELECT count(*)::int FROM public.journal_lines WHERE business_id=$1) AS journal_lines,
       (SELECT count(*)::int FROM public.invoices WHERE business_id=$1) AS invoices,
       (SELECT count(*)::int FROM public.invoice_payments WHERE business_id=$1) AS invoice_payments,
       (SELECT count(*)::int FROM public.expenses WHERE business_id=$1) AS expenses,
       (SELECT count(*)::int FROM public.expense_payments WHERE business_id=$1) AS expense_payments,
       (SELECT count(*)::int FROM public.stock_movements WHERE business_id=$1) AS stock_movements,
       (SELECT count(*)::int FROM public.inventory_balances WHERE business_id=$1) AS inventory_balances,
       (SELECT count(*)::int FROM public.audit_log WHERE business_id=$1) AS audit_log,
       (SELECT md5(coalesce(string_agg(to_jsonb(je)::text, E'\\n' ORDER BY je.id::text), ''))
          FROM public.journal_entries je WHERE je.business_id=$1) AS journal_entries_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(jl)::text, E'\\n' ORDER BY jl.id::text), ''))
          FROM public.journal_lines jl WHERE jl.business_id=$1) AS journal_lines_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, E'\\n' ORDER BY i.id::text), ''))
          FROM public.invoices i WHERE i.business_id=$1) AS invoices_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(ip)::text, E'\\n' ORDER BY ip.id::text), ''))
          FROM public.invoice_payments ip WHERE ip.business_id=$1) AS invoice_payments_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(e)::text, E'\\n' ORDER BY e.id::text), ''))
          FROM public.expenses e WHERE e.business_id=$1) AS expenses_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(ep)::text, E'\\n' ORDER BY ep.id::text), ''))
          FROM public.expense_payments ep WHERE ep.business_id=$1) AS expense_payments_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(sm)::text, E'\\n' ORDER BY sm.id::text), ''))
          FROM public.stock_movements sm WHERE sm.business_id=$1) AS stock_movements_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(ib)::text, E'\\n' ORDER BY ib.id::text), ''))
          FROM public.inventory_balances ib WHERE ib.business_id=$1) AS inventory_balances_digest,
       (SELECT md5(coalesce(string_agg(to_jsonb(al)::text, E'\\n' ORDER BY al.id::text), ''))
          FROM public.audit_log al WHERE al.business_id=$1) AS audit_log_digest`,
    [businessId],
  );
  const row = result.rows[0];
  return {
    journalEntries: Number(row.journal_entries),
    journalLines: Number(row.journal_lines),
    invoices: Number(row.invoices),
    invoicePayments: Number(row.invoice_payments),
    expenses: Number(row.expenses),
    expensePayments: Number(row.expense_payments),
    stockMovements: Number(row.stock_movements),
    inventoryBalances: Number(row.inventory_balances),
    auditLog: Number(row.audit_log),
    journalEntriesDigest: String(row.journal_entries_digest),
    journalLinesDigest: String(row.journal_lines_digest),
    invoicesDigest: String(row.invoices_digest),
    invoicePaymentsDigest: String(row.invoice_payments_digest),
    expensesDigest: String(row.expenses_digest),
    expensePaymentsDigest: String(row.expense_payments_digest),
    stockMovementsDigest: String(row.stock_movements_digest),
    inventoryBalancesDigest: String(row.inventory_balances_digest),
    auditLogDigest: String(row.audit_log_digest),
  };
}

async function setupFixture(database: DatabaseFixture, organizations: Organizations): Promise<ReversalFixture> {
  const businessId = organizations.A.business;
  const branchId = organizations.A.branch;
  const debitAccountId = await createAccount(database.client, businessId, 'R13-RG-100', 'R13 reversal guard asset', 'asset', 'debit');
  const creditAccountId = await createAccount(database.client, businessId, 'R13-RG-400', 'R13 reversal guard income', 'income', 'credit');

  const manual = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId, entryNumber: 'R13-RG-MANUAL',
  });

  const invoiceResult = await database.client.query(
    `INSERT INTO public.invoices (
       business_id, contact_id, branch_id, invoice_number, invoice_type,
       issue_date, due_date, currency, exchange_rate, status, amount_paid,
       subtotal, taxable_amount, total_amount, vat_amount, wht_amount,
       discount_amount, discount_percent, rate_is_stale, ar_account_id, revenue_account_id
     ) VALUES (
       $1,$2,$3,'R13-RG-INVOICE','invoice',current_date,current_date,
       'MWK',1,'sent',0,100,100,100,0,0,0,0,false,$4,$5
     ) RETURNING id`,
    [businessId, organizations.A.customer, branchId, debitAccountId, creditAccountId],
  );
  const invoiceId = String(invoiceResult.rows[0].id);

  const invoiceIssuance = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-ISSUANCE', sourceType: 'invoice', sourceId: invoiceId,
  });
  const invoiceReceipt = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-RECEIPT', sourceType: 'invoice', sourceId: null,
  });
  const invoiceCogs = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-COGS', sourceType: 'inventory_cogs', sourceId: invoiceId,
  });
  await database.client.query(
    `INSERT INTO public.invoice_payments (
       business_id, invoice_id, journal_entry_id, amount, currency, exchange_rate,
       payment_date, payment_method, rate_is_stale
     ) VALUES ($1,$2,$3,100,'MWK',1,current_date,'cash',false)`,
    [businessId, invoiceId, invoiceReceipt],
  );
  const invoiceHeaderLinked = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-INVOICE-HEADER', sourceType: 'manual', sourceId: null,
  });
  const invoicePostingKeyLinked = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-INVOICE-KEY', sourceType: 'manual', sourceId: null,
    postingKey: `invoice:${invoiceId}`,
  });
  const invoicePostingKeyPrefixed = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-INVOICE-KEY-SUFFIX', sourceType: 'manual', sourceId: null,
    postingKey: `invoice:${invoiceId}:legacy-cogs`,
  });
  await database.client.query('UPDATE public.invoices SET journal_entry_id=$2 WHERE id=$1', [invoiceId, invoiceHeaderLinked]);

  const expenseResult = await database.client.query(
    `INSERT INTO public.expenses (
       business_id, branch_id, expense_number, expense_type, expense_date,
       currency, exchange_rate, status, amount_paid, subtotal, total_amount,
       vat_amount, wht_amount, discount_amount, discount_percent, rate_is_stale
     ) VALUES (
       $1,$2,'R13-RG-BILL','bill',current_date,'MWK',1,'approved',0,100,100,0,0,0,0,false
     ) RETURNING id`,
    [businessId, branchId],
  );
  const expenseId = String(expenseResult.rows[0].id);
  const supplierBill = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-BILL-JOURNAL', sourceType: 'expense', sourceId: expenseId,
  });
  const supplierPayment = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-BILL-PAYMENT', sourceType: 'expense', sourceId: null,
  });
  await database.client.query(
    `INSERT INTO public.expense_payments (
       business_id, expense_id, journal_entry_id, amount, currency, exchange_rate,
       payment_date, payment_method, rate_is_stale
     ) VALUES ($1,$2,$3,100,'MWK',1,current_date,'cash',false)`,
    [businessId, expenseId, supplierPayment],
  );
  const supplierHeaderLinked = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-BILL-HEADER', sourceType: 'manual', sourceId: null,
  });
  const supplierPostingKeyLinked = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-BILL-KEY', sourceType: 'manual', sourceId: null,
    postingKey: `expense:${expenseId}`,
  });
  const supplierPostingKeyPrefixed = await createBalancedJournal(database.client, {
    businessId, branchId, debitAccountId, creditAccountId,
    entryNumber: 'R13-RG-BILL-KEY-SUFFIX', sourceType: 'manual', sourceId: null,
    postingKey: `expense:${expenseId}:payment:legacy`,
  });
  await database.client.query('UPDATE public.expenses SET journal_entry_id=$2 WHERE id=$1', [expenseId, supplierHeaderLinked]);

  const writeState = await lifecycleWriteState(database.client, businessId);

  await database.client.query('CREATE SEQUENCE public.r13_reversal_guard_write_detector START WITH 1');
  await database.client.query(`
    CREATE FUNCTION public.r13_reversal_guard_track_write()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM nextval('public.r13_reversal_guard_write_detector');
      RETURN COALESCE(NEW, OLD);
    END;
    $$;
    CREATE TRIGGER r13_reversal_guard_entry_write_detector
      BEFORE INSERT OR UPDATE OR DELETE ON public.journal_entries
      FOR EACH ROW EXECUTE FUNCTION public.r13_reversal_guard_track_write();
    CREATE TRIGGER r13_reversal_guard_line_write_detector
      BEFORE INSERT OR UPDATE OR DELETE ON public.journal_lines
      FOR EACH ROW EXECUTE FUNCTION public.r13_reversal_guard_track_write();

    -- A test-only stand-in for a future authorised document command. It owns
    -- the private bridge call, while the browser role can never execute the
    -- bridge itself or insert a marker row.
    CREATE FUNCTION public.r13_authorized_document_reversal_command(p_original_id uuid)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    DECLARE
      v_result jsonb;
      v_marker_count integer;
    BEGIN
      SELECT ledgr_private.run_trusted_journal_command(
        p_original_id,
        'R13-RG-TRUSTED',
        current_date,
        'R13 synthetic server command'
      ) INTO v_result;
      SELECT count(*) INTO v_marker_count
      FROM ledgr_private.journal_command_context;
      RETURN v_result || jsonb_build_object('markerCount', v_marker_count);
    END;
    $$;
    REVOKE ALL ON FUNCTION public.r13_authorized_document_reversal_command(uuid)
      FROM PUBLIC, anon, service_role;
    GRANT EXECUTE ON FUNCTION public.r13_authorized_document_reversal_command(uuid) TO authenticated;
  `);

  return {
    manual,
    invoiceIssuance,
    invoiceReceipt,
    invoiceCogs,
    invoiceHeaderLinked,
    invoicePostingKeyLinked,
    invoicePostingKeyPrefixed,
    supplierBill,
    supplierPayment,
    supplierHeaderLinked,
    supplierPostingKeyLinked,
    supplierPostingKeyPrefixed,
    writeState,
  };
}

beforeAll(async () => {
  try {
    db = await createDatabaseFixture();
  } catch (error) {
    replayError = String((error as Error).message).startsWith('Migration ')
      ? (error as Error).message
      : safeError(error);
    return;
  }
  try {
    const organizations = await seedFixture(db.client);
    await enableRetailModel(db.client, organizations);
    state = {
      database: db,
      organizations,
      reversalFixture: await setupFixture(db, organizations),
    };
  } catch (error) {
    setupError = safeError(error);
  }
});

afterAll(async () => {
  if (db) await db.cleanup();
});

function requireState(): LifecycleGuardState {
  if (!db) throw new Blocked(`Database bootstrap/replay unavailable: ${replayError}`);
  if (!state) throw new Blocked(`Synthetic guard fixture unavailable: ${setupError}`);
  return state;
}

async function genericReversalError(entryId: string, entryNumber: string): Promise<{ code?: string; message?: string }> {
  const { database } = requireState();
  try {
    await database.asRole(
      'authenticated',
      identities.A_owner.id,
      'SELECT public.reverse_journal_entry($1,$2,current_date,$3)',
      [entryId, entryNumber, 'R13 synthetic lifecycle guard check'],
    );
  } catch (error) {
    return error as { code?: string; message?: string; detail?: string; hint?: string; where?: string };
  }
  throw new Error('Expected generic reversal to be refused.');
}

async function expectLifecycleRefusal(entryId: string, entryNumber: string): Promise<void> {
  const { database, organizations } = requireState();
  const before = await lifecycleWriteState(database.client, organizations.A.business);
  const error = await genericReversalError(entryId, entryNumber);
  expect(error.code).toBe('55000');
  expect(error.message).toBe(LIFECYCLE_REFUSAL_MESSAGE);
  expect(await lifecycleWriteState(database.client, organizations.A.business)).toEqual(before);
}

async function isDocumentControlled(entryId: string): Promise<boolean> {
  const { database } = requireState();
  const result = await database.asRole(
    'authenticated',
    identities.A_owner.id,
    'SELECT public.is_journal_entry_document_controlled($1) AS document_controlled',
    [entryId],
  );
  return result.rows[0].document_controlled === true;
}

async function eligibilityError(
  role: 'anon' | 'authenticated',
  userId: string | null,
  entryId: string,
): Promise<{ code?: string; message?: string }> {
  const { database } = requireState();
  try {
    await database.asRole(
      role,
      userId,
      'SELECT public.is_journal_entry_document_controlled($1)',
      [entryId],
    );
  } catch (error) {
    return error as { code?: string; message?: string };
  }
  throw new Error('Expected document-control eligibility call to be refused.');
}

test(meta(
  'REVERSAL.UI.ELIGIBILITY.SERVER-PREDICATE',
  'The read-only server predicate reports document control for every guarded invoice/supplier-bill shape and false for a manual journal.',
  'supabase/migrations/20270201000000_journal_document_control_eligibility.sql',
), async () => {
  const { reversalFixture } = requireState();
  const controlled = [
    reversalFixture.invoiceIssuance,
    reversalFixture.invoiceReceipt,
    reversalFixture.invoiceCogs,
    reversalFixture.invoiceHeaderLinked,
    reversalFixture.invoicePostingKeyLinked,
    reversalFixture.invoicePostingKeyPrefixed,
    reversalFixture.supplierBill,
    reversalFixture.supplierPayment,
    reversalFixture.supplierHeaderLinked,
    reversalFixture.supplierPostingKeyLinked,
    reversalFixture.supplierPostingKeyPrefixed,
  ];

  for (const entryId of controlled) {
    expect(await isDocumentControlled(entryId)).toBe(true);
  }
  expect(await isDocumentControlled(reversalFixture.manual)).toBe(false);
});

test(meta(
  'REVERSAL.UI.ELIGIBILITY.PRIVILEGE-AND-TENANT-ISOLATION',
  'The public eligibility RPC grants EXECUTE only to authenticated/service_role, an anonymous caller is refused, and another organisation cannot distinguish an existing foreign journal from a random UUID.',
  'supabase/migrations/20270201000000_journal_document_control_eligibility.sql',
), async () => {
  const { database, reversalFixture } = requireState();
  const privileges = await database.client.query(`
    SELECT
      has_function_privilege('anon', 'public.is_journal_entry_document_controlled(uuid)', 'execute') AS anon_execute,
      has_function_privilege('authenticated', 'public.is_journal_entry_document_controlled(uuid)', 'execute') AS authenticated_execute,
      has_function_privilege('service_role', 'public.is_journal_entry_document_controlled(uuid)', 'execute') AS service_role_execute,
      EXISTS (
        SELECT 1
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
        WHERE p.oid = 'public.is_journal_entry_document_controlled(uuid)'::regprocedure
          AND acl.grantee = 0
          AND acl.privilege_type = 'EXECUTE'
      ) AS public_execute,
      has_function_privilege('anon', 'ledgr_private.is_journal_entry_document_controlled(uuid)', 'execute') AS anon_private_execute,
      has_function_privilege('authenticated', 'ledgr_private.is_journal_entry_document_controlled(uuid)', 'execute') AS authenticated_private_execute,
      has_function_privilege('service_role', 'ledgr_private.is_journal_entry_document_controlled(uuid)', 'execute') AS service_role_private_execute
  `);
  expect(privileges.rows[0]).toEqual({
    anon_execute: false,
    authenticated_execute: true,
    service_role_execute: true,
    public_execute: false,
    anon_private_execute: false,
    authenticated_private_execute: false,
    service_role_private_execute: false,
  });

  const anonymous = await eligibilityError('anon', null, reversalFixture.manual);
  expect(anonymous.code).toBe('42501');

  const foreignJournal = await eligibilityError(
    'authenticated',
    identities.B_owner.id,
    reversalFixture.manual,
  );
  const randomUuid = await eligibilityError(
    'authenticated',
    identities.B_owner.id,
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
  );
  const foreignResult = { code: foreignJournal.code, message: foreignJournal.message };
  const randomResult = { code: randomUuid.code, message: randomUuid.message };
  expect(foreignResult).toEqual(randomResult);
  expect(foreignResult).toEqual({
    code: 'P0002',
    message: 'Journal entry was not found or is not available for reversal eligibility.',
  });
});

test(meta(
  'REVERSAL.GUARD.INVOICE.SHAPES.ZERO-WRITE',
  'The generic command refuses synthetic invoice issuance, payment-settlement, and COGS journals before any lifecycle write; originals remain posted and no reversal rows exist.',
  'supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, organizations, reversalFixture } = requireState();
  const ids = [reversalFixture.invoiceIssuance, reversalFixture.invoiceReceipt, reversalFixture.invoiceCogs];
  for (const [index, id] of ids.entries()) {
    await expectLifecycleRefusal(id, `R13-RG-DENY-I-${index + 1}`);
  }

  const originals = await database.client.query(
    'SELECT id, status::text AS status, reversed_by FROM public.journal_entries WHERE id = ANY($1::uuid[]) ORDER BY id',
    [ids],
  );
  expect(originals.rows).toHaveLength(3);
  expect(originals.rows).toEqual(expect.arrayContaining(ids.map((id) => expect.objectContaining({ id, status: 'posted', reversed_by: null }))));

  expect(await lifecycleWriteState(database.client, organizations.A.business)).toEqual(reversalFixture.writeState);
  const detector = await database.client.query('SELECT is_called FROM public.r13_reversal_guard_write_detector');
  expect(detector.rows[0].is_called).toBe(false);
});

test(meta(
  'REVERSAL.GUARD.SUPPLIER-BILL.SHAPES.ZERO-WRITE',
  'The generic command also refuses a supplier-bill journal and a supplier-payment settlement journal, preventing the same client-side document/payment/stock half-reversal pattern.',
  'supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, organizations, reversalFixture } = requireState();
  for (const [index, id] of [reversalFixture.supplierBill, reversalFixture.supplierPayment].entries()) {
    await expectLifecycleRefusal(id, `R13-RG-DENY-E-${index + 1}`);
  }

  const originals = await database.client.query(
    'SELECT status::text AS status, reversed_by FROM public.journal_entries WHERE id = ANY($1::uuid[]) ORDER BY id',
    [[reversalFixture.supplierBill, reversalFixture.supplierPayment]],
  );
  expect(originals.rows).toEqual([
    { status: 'posted', reversed_by: null },
    { status: 'posted', reversed_by: null },
  ]);
  expect(await lifecycleWriteState(database.client, organizations.A.business)).toEqual(reversalFixture.writeState);
  const detector = await database.client.query('SELECT is_called FROM public.r13_reversal_guard_write_detector');
  expect(detector.rows[0].is_called).toBe(false);
});

test(meta(
  'REVERSAL.GUARD.LEGACY-DOCUMENT-LINKS.ZERO-WRITE',
  'Legacy invoice/supplier-bill header links plus exact and document-prefixed posting keys are refused before any journal, document, payment, stock, or audit write.',
  'supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, organizations, reversalFixture } = requireState();
  const ids = [
    reversalFixture.invoiceHeaderLinked,
    reversalFixture.invoicePostingKeyLinked,
    reversalFixture.invoicePostingKeyPrefixed,
    reversalFixture.supplierHeaderLinked,
    reversalFixture.supplierPostingKeyLinked,
    reversalFixture.supplierPostingKeyPrefixed,
  ];
  for (const [index, id] of ids.entries()) {
    await expectLifecycleRefusal(id, `R13-RG-DENY-LEGACY-${index + 1}`);
  }
  const originals = await database.client.query(
    'SELECT status::text AS status, reversed_by FROM public.journal_entries WHERE id = ANY($1::uuid[]) ORDER BY id',
    [ids],
  );
  expect(originals.rows).toHaveLength(6);
  expect(originals.rows).toEqual(expect.arrayContaining(
    ids.map(() => expect.objectContaining({ status: 'posted', reversed_by: null })),
  ));
  expect(await lifecycleWriteState(database.client, organizations.A.business)).toEqual(reversalFixture.writeState);
  const detector = await database.client.query('SELECT is_called FROM public.r13_reversal_guard_write_detector');
  expect(detector.rows[0].is_called).toBe(false);
});

test(meta(
  'REVERSAL.GUARD.PUBLIC-SIGNATURE-AND-PRIVATE-CONTEXT',
  'No client-callable bypass argument exists. Authenticated and service roles have no execute privilege on the private bridge or context table, while a test-only server-owned command can establish and clear its backend/transaction marker.',
  'supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, organizations, reversalFixture } = requireState();
  const privileges = await database.client.query(`
    SELECT
      pg_get_function_arguments('public.reverse_journal_entry(uuid,text,date,text)'::regprocedure) AS generic_arguments,
      has_function_privilege('authenticated', 'ledgr_private.run_trusted_journal_command(uuid,text,date,text)', 'execute') AS authenticated_bridge_execute,
      has_function_privilege('service_role', 'ledgr_private.run_trusted_journal_command(uuid,text,date,text)', 'execute') AS service_bridge_execute,
      has_table_privilege('authenticated', 'ledgr_private.journal_command_context', 'insert') AS authenticated_context_insert,
      has_table_privilege('service_role', 'ledgr_private.journal_command_context', 'insert') AS service_context_insert
  `);
  const row = privileges.rows[0];
  expect(String(row.generic_arguments)).not.toMatch(/trusted|bypass|allow/i);
  expect(String(row.generic_arguments).split(',')).toHaveLength(4);
  expect(row.authenticated_bridge_execute).toBe(false);
  expect(row.service_bridge_execute).toBe(false);
  expect(row.authenticated_context_insert).toBe(false);
  expect(row.service_context_insert).toBe(false);

  let bridgeDenied: { code?: string } | undefined;
  try {
    await database.asRole(
      'authenticated', identities.A_owner.id,
      'SELECT ledgr_private.run_trusted_journal_command($1,$2,current_date,$3)',
      [reversalFixture.invoiceIssuance, 'R13-RG-NO-BRIDGE', 'R13 synthetic caller probe'],
    );
  } catch (error) {
    bridgeDenied = error as { code?: string };
  }
  expect(bridgeDenied?.code).toBe('42501');

  // An authenticated RPC client has no route to establish the marker: the
  // context table rejects the insert, and a made-up RPC flag is not part of
  // reverse_journal_entry's fixed four-argument signature. After both
  // attempts, the ordinary generic call is still refused by the lifecycle
  // guard rather than acquiring a client-supplied bypass.
  let markerInsertDenied: { code?: string } | undefined;
  try {
    await database.asRole(
      'authenticated', identities.A_owner.id,
      `INSERT INTO ledgr_private.journal_command_context (
         backend_pid, transaction_id, original_journal_entry_id
       ) VALUES (pg_backend_pid(), txid_current(), $1)`,
      [reversalFixture.invoiceReceipt],
    );
  } catch (error) {
    markerInsertDenied = error as { code?: string };
  }
  expect(markerInsertDenied?.code).toBe('42501');

  let flagAttemptDenied: { code?: string; message?: string } | undefined;
  try {
    await database.asRole(
      'authenticated', identities.A_owner.id,
      'SELECT public.reverse_journal_entry($1,$2,current_date,$3,$4)',
      [
        reversalFixture.invoiceReceipt,
        'R13-RG-CLIENT-FLAG',
        'R13 synthetic client bypass attempt',
        true,
      ],
    );
  } catch (error) {
    flagAttemptDenied = error as { code?: string; message?: string };
  }
  expect(flagAttemptDenied?.code).toBe('42883');

  const beforeClientAttempt = await lifecycleWriteState(database.client, organizations.A.business);
  const stillRefused = await genericReversalError(reversalFixture.invoiceReceipt, 'R13-RG-CLIENT-STILL-REFUSED');
  expect(stillRefused.code).toBe('55000');
  expect(stillRefused.message).toBe(LIFECYCLE_REFUSAL_MESSAGE);
  expect(await lifecycleWriteState(database.client, organizations.A.business)).toEqual(beforeClientAttempt);

  await database.asRole('authenticated', identities.A_owner.id, async (client: QueryClient) => {
    const result = await client.query(
      'SELECT public.r13_authorized_document_reversal_command($1) AS result',
      [reversalFixture.invoiceIssuance],
    );
    const commandResult = result.rows[0].result as { reversalJournalEntryId?: string; markerCount?: number };
    expect(commandResult.reversalJournalEntryId).toBeTruthy();
    expect(Number(commandResult.markerCount)).toBe(0);
    const original = await client.query('SELECT status::text AS status FROM public.journal_entries WHERE id=$1', [reversalFixture.invoiceIssuance]);
    expect(original.rows[0].status).toBe('reversed');
  });
});

test(meta(
  'REVERSAL.GUARD.MANUAL-JOURNAL-ALLOWED',
  'A standalone posted manual journal remains reversible through the public generic command.',
  'supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, reversalFixture } = requireState();
  await database.asRole('authenticated', identities.A_owner.id, async (client: QueryClient) => {
    const result = await client.query(
      'SELECT public.reverse_journal_entry($1,$2,current_date,$3) AS result',
      [reversalFixture.manual, 'R13-RG-MANUAL-REV', 'R13 synthetic manual correction'],
    );
    const reversalId = (result.rows[0].result as { reversalJournalEntryId?: string }).reversalJournalEntryId;
    expect(reversalId).toBeTruthy();
    const original = await client.query('SELECT status::text AS status, reversed_by FROM public.journal_entries WHERE id=$1', [reversalFixture.manual]);
    expect(original.rows[0]).toMatchObject({ status: 'reversed', reversed_by: reversalId });
    const lines = await client.query('SELECT count(*)::int AS count FROM public.journal_lines WHERE journal_entry_id=$1', [reversalId]);
    expect(Number(lines.rows[0].count)).toBe(2);
  });
});

test(meta(
  'REVERSAL.GUARD.POS-VOID-ALLOWED',
  'The existing atomic POS Void command remains available and voids its sale without using the generic journal reversal path.',
  'supabase/migrations/20261016000000_retail_sale_path_fixes.sql + supabase/migrations/20270131000000_guard_document_lifecycle_journal_reversal.sql',
), async () => {
  const { database, organizations } = requireState();
  await database.asRole('authenticated', identities.A_admin.id, async (client: QueryClient) => {
    const sale = await client.query('SELECT public.post_pos_sale_plan_gated($1::jsonb) AS result', [JSON.stringify(saleFixture(organizations.A, 913))]);
    const invoiceId = String((sale.rows[0].result as { id: string }).id);
    const voided = await client.query('SELECT public.void_pos_sale_command($1::jsonb) AS result', [JSON.stringify({
      business_id: organizations.A.business,
      invoice_id: invoiceId,
      command_key: 'r13-rg-pos-void-913',
      reason: 'R13 synthetic lifecycle-guard regression',
    })]);
    expect((voided.rows[0].result as { idempotent?: boolean }).idempotent).toBe(false);
    const invoice = await client.query('SELECT status::text AS status FROM public.invoices WHERE id=$1', [invoiceId]);
    expect(invoice.rows[0].status).toBe('void');
  });
});
