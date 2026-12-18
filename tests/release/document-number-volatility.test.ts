/**
 * Regression evidence for the volatility defect introduced by 20270223000000.
 *
 * The full migration replay captures the function immediately before the new
 * ALTER: it is STABLE, and the same call in a READ ONLY transaction fails with
 * SQLSTATE 25006. After replay, catalog assertions require VOLATILE while
 * SECURITY DEFINER, search_path and grants remain intact. The remaining probes
 * exercise all three kinds, authorization, and independent concurrent sessions.
 *
 * The release harness starts PostgreSQL, not PostgREST. Calls below execute the
 * real SQL function under authenticated role/JWT claims; actual PostgREST HTTP
 * routing is therefore not covered by this harness.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { Blocked, evidenceSuite, safeError } from './evidence';

const MIGRATION_FILE = '20270308000000_reserve_next_document_number_volatility.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const LAYER =
  'Isolated PostgreSQL 17 full migration replay; synthetic identities/business; SQL calls under authenticated JWT claims; READ ONLY regression simulation; not PostgREST HTTP; no customer data.';
const RESERVE_SQL =
  'SELECT public.reserve_next_document_number($1::uuid, $2::text) AS number';
const test = evidenceSuite('document-number-volatility');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'R13',
  source: MIGRATION_PATH,
  layer: LAYER,
});

const USERS = {
  owner: '88000000-0000-4000-8000-000000000001',
  viewer: '88000000-0000-4000-8000-000000000002',
  cashier: '88000000-0000-4000-8000-000000000003',
  payrollManager: '88000000-0000-4000-8000-000000000004',
  nonMember: '88000000-0000-4000-8000-000000000005',
};

type QueryClient = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};
type MigrationClient = QueryClient & {
  on: (event: string, callback: (message: { channel: string; payload?: string | null }) => void) => void;
};

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let replayError = '';
let businessId = '';
let preMigrationVolatility = '';
let preMigrationInvariant: Record<string, unknown> | null = null;
let preMigrationReadOnlySqlState = '';
let reloadNotification = '';

function preservedFunctionCatalog(row: Record<string, unknown>) {
  return {
    security_definer: row.security_definer,
    function_config: row.function_config,
    public_execute: row.public_execute,
    anon_execute: row.anon_execute,
    authenticated_execute: row.authenticated_execute,
    service_role_execute: row.service_role_execute,
  };
}

async function seedBeforeForwardMigration(client: QueryClient) {
  const users = [
    [USERS.owner, 'docnum-owner@example.invalid'],
    [USERS.viewer, 'docnum-viewer@example.invalid'],
    [USERS.cashier, 'docnum-cashier@example.invalid'],
    [USERS.payrollManager, 'docnum-payroll@example.invalid'],
    [USERS.nonMember, 'docnum-outsider@example.invalid'],
  ] as const;
  for (const [id, email] of users) {
    await client.query(
      'INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING',
      [id, email],
    );
  }

  await client.query(
    "SELECT set_config('request.jwt.claim.sub', $1, false), " +
      "set_config('request.jwt.claim.role', 'service_role', false)",
    [USERS.owner],
  );
  const created = await client.query(
    `SELECT public.create_business_with_owner(
       $1, 'Volatility fixture', NULL, NULL, NULL, false, 'MWK', '07-01',
       'Africa/Blantyre', NULL, NULL, 'Malawi', NULL, NULL, NULL, 'INV', 'EXP', 'PAY'
     ) AS id`,
    ['Volatility fixture'],
  );
  businessId = String(created.rows[0].id);

  for (const [id, role] of [
    [USERS.viewer, 'viewer'],
    [USERS.cashier, 'cashier'],
    [USERS.payrollManager, 'payroll_manager'],
  ] as const) {
    await client.query(
      `INSERT INTO public.business_users (business_id, user_id, role, is_active)
       VALUES ($1::uuid, $2::uuid, $3::public.user_role, true)`,
      [businessId, id, role],
    );
  }

  await client.query('BEGIN READ ONLY');
  try {
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true), " +
        "set_config('request.jwt.claim.role', 'authenticated', true)",
      [USERS.owner],
    );
    await client.query('SET LOCAL ROLE authenticated');
    await client.query(RESERVE_SQL, [businessId, 'invoice']);
  } catch (error) {
    preMigrationReadOnlySqlState = (error as { code?: string }).code ?? '';
  } finally {
    await client.query('ROLLBACK');
  }
}

beforeAll(async () => {
  try {
    db = await createDatabaseFixture({
      beforeMigration: async ({ client, name }: { client: MigrationClient; name: string }) => {
        if (name !== MIGRATION_FILE) return;

        const prior = await client.query(
          `SELECT p.provolatile AS volatility,
                  p.prosecdef AS security_definer,
                  p.proconfig AS function_config,
                  EXISTS (
                    SELECT 1
                      FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                     WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
                  ) AS public_execute,
                  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
             FROM pg_proc p
            WHERE p.oid = 'public.reserve_next_document_number(uuid, text)'::regprocedure`,
        );
        preMigrationVolatility = String(prior.rows[0]?.volatility ?? '');
        if (prior.rows[0]) preMigrationInvariant = preservedFunctionCatalog(prior.rows[0]);
        await client.query('LISTEN pgrst');
        client.on('notification', (notification) => {
          if (notification.channel === 'pgrst') {
            reloadNotification = String(notification.payload ?? '');
          }
        });
        await seedBeforeForwardMigration(client);
      },
    });
  } catch (error) {
    replayError = safeError(error);
  }
}, 420_000);

afterAll(async () => {
  await db?.cleanup?.();
}, 60_000);

function ready() {
  if (!db) throw new Blocked(`Full migration replay unavailable: ${replayError || 'database not initialized'}`);
  if (!businessId) throw new Blocked('Synthetic business fixture was not created before the forward migration.');
}

async function counters() {
  const row = (await db.client.query(
    `SELECT invoice_next_number::text AS invoice,
            expense_next_number::text AS expense,
            payroll_next_number::text AS payroll
       FROM public.businesses WHERE id = $1::uuid`,
    [businessId],
  )).rows[0];
  return {
    invoice: Number(row.invoice),
    expense: Number(row.expense),
    payroll: Number(row.payroll),
  };
}

function numberSuffix(value: string): number {
  const match = value.match(/-(\d+)$/);
  if (!match) throw new Error('Document number did not end in a numeric sequence.');
  return Number(match[1]);
}

test(
  meta(
    'DOCNUM.VOLATILITY.CATALOG',
    'Replay observes the old STABLE/read-only 25006 failure before the forward migration, then provolatile=v afterward with SECURITY DEFINER, search_path and existing grants unchanged; the migration sends a PostgREST reload notification',
  ),
  async () => {
    ready();
    expect(db.migrations.map((migration) => migration.name)).toContain(MIGRATION_FILE);
    expect(preMigrationVolatility).toBe('s');
    expect(preMigrationReadOnlySqlState).toBe('25006');
    expect(preMigrationInvariant).toEqual({
      security_definer: true,
      function_config: ['search_path=public'],
      public_execute: false,
      anon_execute: false,
      authenticated_execute: true,
      service_role_execute: true,
    });

    const result = await db.client.query(
      `SELECT p.provolatile AS volatility,
              p.prosecdef AS security_definer,
              p.proconfig AS function_config,
              EXISTS (
                SELECT 1
                  FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                 WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
              ) AS public_execute,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
         FROM pg_proc p
        WHERE p.oid = 'public.reserve_next_document_number(uuid, text)'::regprocedure`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ volatility: 'v' });
    expect(preservedFunctionCatalog(result.rows[0])).toEqual(preMigrationInvariant);
    expect(preservedFunctionCatalog(result.rows[0])).toEqual({
      security_definer: true,
      function_config: ['search_path=public'],
      public_execute: false,
      anon_execute: false,
      authenticated_execute: true,
      service_role_execute: true,
    });
    expect(reloadNotification).toBe('reload schema');
  },
);

test(
  meta(
    'DOCNUM.KINDS.AUTHORIZED',
    'Authenticated general writers reserve invoice and expense numbers, and payroll_manager reserves payroll numbers, using each kind’s own prefix/counter',
  ),
  async () => {
    ready();
    const initial = await counters();
    const cases = [
      { uid: USERS.owner, kind: 'invoice', prefix: 'INV', counter: initial.invoice },
      { uid: USERS.owner, kind: 'expense', prefix: 'EXP', counter: initial.expense },
      { uid: USERS.payrollManager, kind: 'payroll', prefix: 'PAY', counter: initial.payroll },
    ] as const;

    for (const item of cases) {
      const result = await db.commitAsRole(
        'authenticated',
        item.uid,
        RESERVE_SQL,
        [businessId, item.kind],
      );
      expect(result.rows[0].number).toBe(`${item.prefix}-${String(item.counter).padStart(4, '0')}`);
    }
  },
);

test(
  meta(
    'DOCNUM.PERMISSIONS',
    'Viewer, cashier, payroll-only, and non-member callers receive 42501 for disallowed kinds; refusals and an invalid kind do not advance any counter',
  ),
  async () => {
    ready();
    const before = await counters();
    const denials = [
      ...(['invoice', 'expense', 'payroll'] as const).map((kind) => [USERS.viewer, kind] as const),
      ...(['invoice', 'expense', 'payroll'] as const).map((kind) => [USERS.cashier, kind] as const),
      [USERS.payrollManager, 'invoice'],
      [USERS.payrollManager, 'expense'],
      ...(['invoice', 'expense', 'payroll'] as const).map((kind) => [USERS.nonMember, kind] as const),
    ];

    for (const [uid, kind] of denials) {
      await expect(
        db.asRole('authenticated', uid, RESERVE_SQL, [businessId, kind]),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      db.asRole('authenticated', USERS.owner, RESERVE_SQL, [businessId, 'quote']),
    ).rejects.toMatchObject({ code: '22023' });
    expect(await counters()).toEqual(before);
  },
);

test(
  meta(
    'DOCNUM.CONCURRENT',
    'Four independent authenticated transactions per document kind reserve unique contiguous numbers without gaps or lost counter increments',
  ),
  async () => {
    ready();
    const start = await counters();
    const jobs = [
      ...Array.from({ length: 4 }, () => ({ uid: USERS.owner, kind: 'invoice' as const, prefix: 'INV' })),
      ...Array.from({ length: 4 }, () => ({ uid: USERS.owner, kind: 'expense' as const, prefix: 'EXP' })),
      ...Array.from({ length: 4 }, () => ({ uid: USERS.payrollManager, kind: 'payroll' as const, prefix: 'PAY' })),
    ];
    const clients = await Promise.all(jobs.map(() => db.createSecondClient()));

    try {
      const values = await Promise.all(jobs.map(async (job, index) => {
        const result = await clients[index].commitAsRole(
          'authenticated',
          job.uid,
          RESERVE_SQL,
          [businessId, job.kind],
        );
        return { ...job, value: String(result.rows[0].number) };
      }));

      for (const [kind, first] of Object.entries(start) as Array<[keyof typeof start, number]>) {
        const group = values.filter((value) => value.kind === kind);
        const suffixes = group.map((value) => {
          expect(value.value).toMatch(new RegExp(`^${value.prefix}-\\d{4}$`));
          return numberSuffix(value.value);
        }).sort((a, b) => a - b);
        expect(new Set(group.map((value) => value.value)).size).toBe(4);
        expect(suffixes).toEqual([first, first + 1, first + 2, first + 3]);
      }

      const end = await counters();
      expect(end).toEqual({
        invoice: start.invoice + 4,
        expense: start.expense + 4,
        payroll: start.payroll + 4,
      });
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
  },
);
