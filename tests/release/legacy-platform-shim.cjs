/**
 * Test-only platform shim for the historical standalone database suites.
 *
 * Plain CommonJS on purpose. The controlled runner copies historical CommonJS
 * suites to a transient `.cjs` file outside `tests/database`, at which point
 * their `require('../../../tests/release/…')` resolves against that transient
 * location; the runner therefore passes this module's absolute path in
 * `require.main`-independent form via LEDGR_PLATFORM_SHIM. Node's CommonJS
 * loader can require an absolute path from anywhere, and an ESM suite can
 * `createRequire(import.meta.url)` the same path.
 *
 * WHY THIS EXISTS
 *
 * `20270207000001_set_user_business_access_auth_role_guard.sql` ends with a
 * hard post-check: if `auth.role()` or `auth.jwt()` does not exist, the
 * migration raises rather than reporting success in a state where the guard it
 * just installed would deny every non-superuser caller. That check is correct
 * and must not be weakened.
 *
 * The standalone suites in `tests/database` predate that migration and build
 * their own minimal `auth` schema — usually just `auth.uid()`. Replaying the
 * corpus through them therefore aborts at 20270207000001, which is why nine
 * ports failed even though the product and the application path were fine.
 *
 * THE BODIES ARE PRODUCTION'S, BYTE FOR BYTE
 *
 * Read-only, from project hsuhuvuxfuufrlejsatw on 2026-12-08:
 *
 *   auth.uid()  -> coalesce(request.jwt.claim.sub GUC,  claims JSON ->> 'sub')::uuid
 *   auth.role() -> coalesce(request.jwt.claim.role GUC, claims JSON ->> 'role')::text
 *   auth.jwt()  -> coalesce(request.jwt.claim GUC, request.jwt.claims GUC)::jsonb
 *
 * `auth.role()` coalescing the claims JSON is the point of the migration under
 * test. A stub that only read the role GUC — or, worse, defaulted to
 * 'authenticated' — makes the coalescing guard look correct while silently
 * denying claims-JSON callers. Two of the nine suites carried a stub exactly
 * like that. Replacing them with production's body corrects a test double that
 * was lying; it does not change what any assertion expects.
 *
 * NOT A PRODUCT MIGRATION. Not deployed. Creates only `auth`-schema helpers.
 */
'use strict';

/** Production's `auth` helper bodies, verbatim `prosrc`. */
const AUTH_HELPERS = Object.freeze({
  uid: `
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
`,
  role: `
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
`,
  jwt: `
  select 
    coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
`,
});

/**
 * SQL installing production's auth.uid(), auth.role() and auth.jwt().
 *
 * Silent about `auth.users` and about grants on purpose: each suite creates the
 * `auth.users` shape its own fixtures need, and widening grants here would be a
 * privilege change no test asked for.
 */
const AUTH_HELPER_SQL = `
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$${AUTH_HELPERS.uid}$fn$;
  CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$${AUTH_HELPERS.role}$fn$;
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $fn$${AUTH_HELPERS.jwt}$fn$;
`;

/**
 * Schema privileges the historical suites already relied on.
 *
 * The suites these replace each carried `GRANT USAGE ON SCHEMA auth TO anon,
 * authenticated, service_role; GRANT SELECT ON auth.users TO …`. Dropping them
 * would be a silent behaviour change: RLS guards such as
 * r01_guard_membership_write() call auth helpers from inside a policy, so an
 * unprivileged app role gets "permission denied for schema auth" instead of the
 * refusal the test is actually asserting. USAGE is what PostgREST's roles need
 * to reach auth.uid()/auth.role()/auth.jwt() at all.
 */
const AUTH_GRANTS_SQL = `
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT SELECT ON auth.users TO anon, authenticated, service_role;
`;

/**
 * Install production's auth helpers on a connected client. Idempotent.
 *
 * Order matters: the schema must exist and the application roles must be able
 * to see it before anything replays a migration that calls the helpers from a
 * policy or a SECURITY DEFINER body.
 *
 * @param {{ query: (sql: string, values?: unknown[]) => Promise<unknown> }} client
 */
async function installAuthHelpers(client) {
  await client.query('CREATE SCHEMA IF NOT EXISTS auth;');
  await client.query(AUTH_HELPER_SQL);
}

/**
 * Assert the installed helpers are production's, so a suite cannot silently
 * drift back to a stub that makes the coalescing guard look correct.
 * Returns the mismatch list; empty means they match.
 * @param {{ query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> }} client
 */
async function authHelperMismatches(client) {
  const { rows } = await client.query(`
    SELECT p.proname AS name, p.prosrc AS body
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'auth' AND p.proname IN ('uid', 'role', 'jwt')
  `);
  const found = new Map(rows.map((row) => [String(row.name), String(row.body)]));
  const mismatches = [];
  for (const name of ['uid', 'role', 'jwt']) {
    if (!found.has(name)) {
      mismatches.push('auth.' + name + '() is missing');
      continue;
    }
    if (found.get(name).trim() !== AUTH_HELPERS[name].trim()) {
      mismatches.push('auth.' + name + '() is not production\'s body');
    }
  }
  return mismatches;
}

/**
 * Grant the application roles USAGE on `auth` and SELECT on this suite's
 * `auth.users` shape. Call after creating `auth.users`.
 * @param {{ query: (sql: string) => Promise<unknown> }} client
 */
async function grantAuthAccess(client) {
  await client.query(AUTH_GRANTS_SQL.replace(/auth\.users/g, 'auth.users'));
}

module.exports = {
  AUTH_HELPERS,
  AUTH_HELPER_SQL,
  AUTH_GRANTS_SQL,
  installAuthHelpers,
  grantAuthAccess,
  authHelperMismatches,
};
