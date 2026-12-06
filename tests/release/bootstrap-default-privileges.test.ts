import { expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { evidenceSuite } from './evidence';

const test = evidenceSuite('bootstrap-default-privileges');

// Inspect new objects before any migration can change the platform defaults.
// The fixture and objects are disposable and never target a hosted database.
test({ id: 'HARNESS.PUBLIC-DEFAULT-PRIVILEGES', expected: 'New public objects match hosted postgres-owner defaults before migration replay', source: 'tests/release/bootstrap.sql', remediation: 'R13', productionVerificationRequired: false }, async () => {
  let checked = false;
  const db = await createDatabaseFixture({
    beforeMigration: async ({ client }: { client: { query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> } }) => {
      if (checked) return;
      checked = true;
      await client.query(`CREATE TABLE public.r13_default_acl_probe (id integer);
        CREATE SEQUENCE public.r13_default_acl_sequence;
        CREATE FUNCTION public.r13_default_acl_function() RETURNS integer LANGUAGE sql AS 'SELECT 1';`);
      const result = await client.query(`
        SELECT role,
          (SELECT bool_and(has_table_privilege(role, 'public.r13_default_acl_probe', privilege)) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER']) privilege) AS table_access,
          has_table_privilege(role, 'public.r13_default_acl_probe', 'TRUNCATE') AS truncate_access,
          (SELECT bool_and(has_sequence_privilege(role, 'public.r13_default_acl_sequence', privilege)) FROM unnest(ARRAY['USAGE','SELECT','UPDATE']) privilege) AS sequence_access,
          has_function_privilege(role, 'public.r13_default_acl_function()', 'EXECUTE') AS function_access
        FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role ORDER BY role`);
      expect(result.rows).toEqual([
        { role: 'anon', table_access: true, truncate_access: false, sequence_access: true, function_access: true },
        { role: 'authenticated', table_access: true, truncate_access: false, sequence_access: true, function_access: true },
        { role: 'service_role', table_access: true, truncate_access: true, sequence_access: true, function_access: true },
      ]);
      await client.query(`DROP FUNCTION public.r13_default_acl_function();
        DROP SEQUENCE public.r13_default_acl_sequence;
        DROP TABLE public.r13_default_acl_probe;`);
    },
  });
  try { expect(checked).toBe(true); } finally { await db.cleanup(); }
});
