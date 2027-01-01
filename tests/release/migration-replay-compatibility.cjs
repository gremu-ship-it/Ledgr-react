'use strict';

// Disposable replay compatibility for the production-only legacy posting
// overload referenced by the sealed 20261230115936 ACL migration.
// Never edits migration SQL or supplies a posting implementation.

const TARGET_MIGRATION = '20261230115936_restrict_internal_inventory_posting_access.sql';

// Older branch snapshots restored a 10-argument production-only overload.
// Current main has the verified 11-argument repository-defined overload.
// The merge checkout can therefore legitimately contain either exact REVOKE.
const SIGNATURE_SQL = 'uuid, text, date, text, text, text, numeric, uuid, uuid, jsonb';
const SIGNATURE_LOOKUP = 'public._ledgr_post_entry(uuid,text,date,text,text,text,numeric,uuid,uuid,jsonb)';
const DROP_SQL = `DROP FUNCTION public._ledgr_post_entry(${SIGNATURE_SQL});`;

const CURRENT_SIGNATURE_SQL = 'uuid, text, date, text, text, text, text, numeric, uuid, uuid, jsonb';
const CURRENT_SIGNATURE_LOOKUP = 'public._ledgr_post_entry(uuid,text,date,text,text,text,text,numeric,uuid,uuid,jsonb)';

async function replayMigration(client, name, source, execute = (sql) => client.query(sql)) {
  const isTarget = name === TARGET_MIGRATION;
  let signatureLookup = SIGNATURE_LOOKUP;
  let needsTemporaryOverload = false;

  if (isTarget) {
    const normalizedSource = source.replace(/\\s+/g, ' ');
    const hasLegacyRevoke = normalizedSource.includes(
      `public._ledgr_post_entry( ${SIGNATURE_SQL} ) FROM PUBLIC, anon, authenticated`,
    );
    const hasCurrentRevoke = normalizedSource.includes(
      `public._ledgr_post_entry( ${CURRENT_SIGNATURE_SQL} ) FROM PUBLIC, anon, authenticated`,
    );

    if (hasLegacyRevoke) {
      // The 10-argument shape is absent from repository history but exists in
      // the production migration's historical target, so provide only a
      // disposable no-op signature for replaying its REVOKE.
      needsTemporaryOverload = true;
      signatureLookup = SIGNATURE_LOOKUP;
    } else if (hasCurrentRevoke) {
      // The 11-argument shape is created by the repository migration chain.
      // It must already exist; do not mask a missing repository function.
      signatureLookup = CURRENT_SIGNATURE_LOOKUP;
    } else {
      throw new Error('Restored inventory ACL migration contains no recognized _ledgr_post_entry overload signature.');
    }
  }

  let createdTemporaryOverload = false;
  if (isTarget) {
    const existing = await client.query('SELECT to_regprocedure($1) IS NOT NULL AS present', [signatureLookup]);
    if (!existing.rows[0].present) {
      if (!needsTemporaryOverload) {
        throw new Error('Repository-defined 11-argument _ledgr_post_entry overload is missing before the restored inventory ACL migration.');
      }
      await client.query(`
        CREATE FUNCTION public._ledgr_post_entry(
          uuid, text, date, text, text, text, numeric, uuid, uuid, jsonb
        )
        RETURNS void
        LANGUAGE plpgsql
        SECURITY INVOKER
        SET search_path = pg_catalog
        AS $compat$
        BEGIN
          RAISE EXCEPTION 'R13 fixture-only legacy _ledgr_post_entry overload is not executable'
            USING ERRCODE = '0A000';
        END;
        $compat$;
      `);
      createdTemporaryOverload = true;
    }
  }

  try {
    const result = await execute(source);
    if (isTarget) {
      const { rows } = await client.query(`
        SELECT
          has_function_privilege('authenticated', $1, 'EXECUTE') AS authenticated_can_execute,
          has_function_privilege('anon', $1, 'EXECUTE') AS anon_can_execute
      `, [signatureLookup]);
      if (rows[0].authenticated_can_execute || rows[0].anon_can_execute) {
        throw new Error('Restored inventory ACL migration did not revoke EXECUTE on the selected _ledgr_post_entry overload.');
      }
    }
    if (createdTemporaryOverload) await client.query(DROP_SQL);
    return result;
  } catch (error) {
    if (createdTemporaryOverload) {
      // A failed migration may leave its explicit transaction aborted. Roll it
      // back before removing the disposable compatibility function.
      try { await client.query('ROLLBACK'); } catch { /* no open transaction */ }
      try {
        const present = await client.query('SELECT to_regprocedure($1) IS NOT NULL AS present', [SIGNATURE_LOOKUP]);
        if (present.rows[0].present) await client.query(DROP_SQL);
      } catch { /* preserve the migration error */ }
    }
    throw error;
  }
}

module.exports = {
  replayMigration,
  TARGET_MIGRATION,
  SIGNATURE_LOOKUP,
  CURRENT_SIGNATURE_LOOKUP,
};
