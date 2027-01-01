#!/usr/bin/env node
/**
 * Deterministic Supabase Database type generator backed by embedded-postgres
 * replaying all repository migrations in `supabase/migrations/*.sql`.
 *
 * Usage:
 *   node scripts/database/generate-db-types.mjs          # writes src/dal/types/database.generated.ts
 *   node scripts/database/generate-db-types.mjs --check  # fails (exit 1) if tracked file differs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseFixture } from '../../tests/release/database.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TARGET_PATH = resolve(ROOT, 'src/dal/types/database.generated.ts');

const checkOnly = process.argv.includes('--check');
const showDiagnostics = process.argv.includes('--diagnostics');
const replayDiagnostics = {
  migrationViewDeclarations: new Map(),
  relationTransitions: [],
  targetHistory: [],
  finalRelations: [],
};

const RELATION_CATALOG_SQL = `
  SELECT c.relname AS name, c.relkind
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm')
  ORDER BY c.relname
`;

function recordViewDeclarations(name, source) {
  const pattern = /\bcreate\s+(?:or\s+replace\s+)?(?:(?:temporary|temp|materialized)\s+)?view\s+(?:if\s+not\s+exists\s+)?(?:(?:"?public"?\s*\.\s*)?)"?([a-zA-Z_][\w$]*)"?/gi;
  for (const match of source.matchAll(pattern)) {
    const viewName = match[1];
    if (!replayDiagnostics.migrationViewDeclarations.has(viewName)) {
      replayDiagnostics.migrationViewDeclarations.set(viewName, []);
    }
    replayDiagnostics.migrationViewDeclarations.get(viewName).push(name);
  }
}

function recordRelationSnapshot(migration, rows) {
  const current = new Map(rows.map((row) => [row.name, row.relkind]));
  const previous = new Map(replayDiagnostics.finalRelations.map((row) => [row.name, row.relkind]));
  if (replayDiagnostics.targetHistory.length === 0) {
    replayDiagnostics.targetHistory.push({
      afterMigration: 'bootstrap',
      relkind: current.get('v_inventory_balance_ledger_drift') ?? null,
    });
  } else {
    const prior = previous.get('v_inventory_balance_ledger_drift') ?? null;
    const next = current.get('v_inventory_balance_ledger_drift') ?? null;
    if (prior !== next) {
      replayDiagnostics.targetHistory.push({ afterMigration: migration, from: prior, to: next });
    }
  }
  const names = new Set([...previous.keys(), ...current.keys()]);
  const changes = [];
  for (const name of names) {
    const from = previous.get(name) ?? null;
    const to = current.get(name) ?? null;
    if (from !== to) changes.push({ name, from, to });
  }
  if (changes.length) replayDiagnostics.relationTransitions.push({ afterMigration: migration, changes });
  replayDiagnostics.finalRelations = rows.map((row) => ({ name: row.name, relkind: row.relkind }));
}

function formatReplayDiagnostics() {
  const declared = [...replayDiagnostics.migrationViewDeclarations.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, migrations]) => ({ name, createdBy: migrations }));
  const actualViews = replayDiagnostics.finalRelations
    .filter((row) => row.relkind === 'v' || row.relkind === 'm');
  const actualNames = new Set(actualViews.map((row) => row.name));
  const declaredNames = new Set(declared.map((row) => row.name));
  const declaredByName = new Map(declared.map((row) => [row.name, row.createdBy]));
  const catalogViews = actualViews.map((row) => ({
    ...row,
    createdBy: declaredByName.get(row.name) ?? [],
  }));
  const viewTransitions = replayDiagnostics.relationTransitions.flatMap((event) => {
    const changes = event.changes.filter((change) =>
      ['v', 'm'].includes(change.from) || ['v', 'm'].includes(change.to));
    return changes.length ? [{ afterMigration: event.afterMigration, changes }] : [];
  });
  const transitions = replayDiagnostics.relationTransitions
    .filter((event) => event.changes.some((change) => change.name === 'v_inventory_balance_ledger_drift'));
  return [
    'Replay relation-catalog diagnostics:',
    `  final public relations: ${replayDiagnostics.finalRelations.length}`,
    `  final public views/materialized views: ${actualViews.length}`,
    `  migration-declared public view names: ${declared.length}`,
    `  declared views absent from catalog: ${JSON.stringify(declared.filter((row) => !actualNames.has(row.name))) }`,
    `  catalog views without a migration declaration: ${JSON.stringify(catalogViews.filter((row) => !declaredNames.has(row.name))) }`,
    `  final catalog views (name, relkind, creating migrations): ${JSON.stringify(catalogViews)}`,
    `  view relation lifecycle by migration: ${JSON.stringify(viewTransitions)}`,
    `  v_inventory_balance_ledger_drift lifecycle: ${JSON.stringify(replayDiagnostics.targetHistory)}`,
    `  migrations changing that relation: ${JSON.stringify(transitions)}`,
  ].join('\n');
}

function quoteKey(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : JSON.stringify(name);
}

function mapPgTypeToTs(typeInfo, enumNames, compositeNames, tablesAndViews) {
  if (!typeInfo) return 'unknown';

  // Array type (`_text`, `_uuid`, `_user_role`, etc.)
  if (typeInfo.typelem && typeInfo.typelem !== 0 && typeInfo.elem) {
    const inner = mapPgTypeToTs(typeInfo.elem, enumNames, compositeNames, tablesAndViews);
    return inner.includes('|') || inner.includes(' ') ? `(${inner})[]` : `${inner}[]`;
  }

  const nsp = typeInfo.nspname;
  const name = typeInfo.typname;

  if (nsp === 'public') {
    if (typeInfo.typtype === 'e' && enumNames.has(name)) {
      return `Database["public"]["Enums"][${JSON.stringify(name)}]`;
    }
    if (typeInfo.typtype === 'c') {
      if (tablesAndViews.tables.has(name)) {
        return `Database["public"]["Tables"][${JSON.stringify(name)}]["Row"]`;
      }
      if (tablesAndViews.views.has(name)) {
        return `Database["public"]["Views"][${JSON.stringify(name)}]["Row"]`;
      }
      if (compositeNames.has(name)) {
        return `Database["public"]["CompositeTypes"][${JSON.stringify(name)}]`;
      }
    }
  }

  switch (name) {
    case 'bool':
      return 'boolean';
    case 'int2':
    case 'int4':
    case 'int8':
    case 'float4':
    case 'float8':
    case 'numeric':
    case 'oid':
      return 'number';
    case 'json':
    case 'jsonb':
      return 'Json';
    case 'text':
    case 'varchar':
    case 'bpchar':
    case 'name':
    case 'uuid':
    case 'date':
    case 'time':
    case 'timetz':
    case 'timestamp':
    case 'timestamptz':
    case 'interval':
    case 'inet':
    case 'cidr':
    case 'macaddr':
    case 'bytea':
    case 'xml':
    case 'citext':
      return 'string';
    case 'void':
      return 'undefined';
    case 'record':
      return 'Record<string, unknown>';
    default:
      return 'unknown';
  }
}

async function loadTypeMap(client) {
  const res = await client.query(`
    SELECT t.oid,
           t.typname,
           t.typtype,
           t.typelem,
           t.typrelid,
           n.nspname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname IN ('pg_catalog', 'public', 'extensions')
  `);
  const byOid = new Map();
  for (const row of res.rows) {
    byOid.set(Number(row.oid), {
      oid: Number(row.oid),
      typname: row.typname,
      typtype: row.typtype,
      typelem: Number(row.typelem),
      typrelid: Number(row.typrelid),
      nspname: row.nspname,
      elem: null,
    });
  }
  for (const entry of byOid.values()) {
    if (entry.typelem && byOid.has(entry.typelem)) {
      entry.elem = byOid.get(entry.typelem);
    }
  }
  return byOid;
}

async function generateDatabaseTypesSource() {
  // Generated types describe the repository migrations, not production's
  // measured column overrides. Pin the fixture to repository shape and restore
  // the caller's environment immediately after fixture creation.
  const previous = process.env.LEDGR_R13_REPO_SHAPE;
  process.env.LEDGR_R13_REPO_SHAPE = '1';
  let db;
  let previousMigration = 'bootstrap';
  let compatibilityStubCreated = false;
  const compatibilityMigration =
    '20261230115936_restrict_internal_inventory_posting_access.sql';
  const compatibilitySignature =
    'uuid, text, date, text, text, text, numeric, uuid, uuid, jsonb';
  try {
    db = await createDatabaseFixture({
      beforeMigration: async ({ client, name, source }) => {
        // Production recorded a legacy 10-argument overload that is absent from
        // the repository migration chain. The restored production ACL migration
        // revokes this exact signature, so model it only while replaying that
        // migration. It must not survive into the generated schema or types.
        if (name === compatibilityMigration) {
          if (compatibilityStubCreated) {
            throw new Error('Legacy _ledgr_post_entry replay stub already exists.');
          }
          await client.query(`
            CREATE FUNCTION public._ledgr_post_entry(
              uuid, text, date, text, text, text, numeric, uuid, uuid, jsonb
            )
            RETURNS void
            LANGUAGE plpgsql
            AS $compat$
            BEGIN
              RETURN;
            END;
            $compat$;
          `);
          compatibilityStubCreated = true;
        } else if (compatibilityStubCreated) {
          await client.query(`
            DROP FUNCTION public._ledgr_post_entry(
              uuid, text, date, text, text, text, numeric, uuid, uuid, jsonb
            );
          `);
          compatibilityStubCreated = false;
        }

        recordViewDeclarations(name, source);
        const catalog = await client.query(RELATION_CATALOG_SQL);
        recordRelationSnapshot(previousMigration, catalog.rows);
        previousMigration = name;
      },
    });
    const finalCatalog = await db.client.query(RELATION_CATALOG_SQL);
    recordRelationSnapshot(previousMigration, finalCatalog.rows);
  } finally {
    if (previous === undefined) delete process.env.LEDGR_R13_REPO_SHAPE;
    else process.env.LEDGR_R13_REPO_SHAPE = previous;
  }
  try {
    const { client } = db;
    const typeMap = await loadTypeMap(client);

    const enumsRes = await client.query(`
      SELECT t.typname AS name,
             array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname = 'public' AND t.typtype = 'e'
      GROUP BY t.typname
      ORDER BY t.typname
    `);
    const enums = enumsRes.rows.map((r) => ({
      name: r.name,
      labels: Array.isArray(r.labels) ? r.labels : String(r.labels).replace(/^\{|\}$/g, '').split(','),
    }));
    const enumNames = new Set(enums.map((e) => e.name));

    const compositesRes = await client.query(`
      SELECT t.typname AS name,
             a.attname AS col_name,
             a.atttypid AS col_type_oid,
             a.attnotnull AS not_null
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_class c ON c.oid = t.typrelid
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public'
        AND t.typtype = 'c'
        AND c.relkind = 'c'
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY t.typname, a.attnum
    `);
    const compositesMap = new Map();
    for (const r of compositesRes.rows) {
      if (!compositesMap.has(r.name)) compositesMap.set(r.name, []);
      compositesMap.get(r.name).push(r);
    }
    const compositeNames = new Set(compositesMap.keys());

    const relsRes = await client.query(`
      SELECT c.oid,
             c.relname AS name,
             c.relkind,
             COALESCE(v.is_updatable = 'YES', false) AS is_updatable
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN information_schema.views v
        ON v.table_schema = n.nspname AND v.table_name = c.relname
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'v', 'm')
      ORDER BY c.relname
    `);

    const tableSet = new Set(
      relsRes.rows.filter((r) => r.relkind === 'r' || r.relkind === 'p').map((r) => r.name),
    );
    const viewSet = new Set(
      relsRes.rows.filter((r) => r.relkind === 'v' || r.relkind === 'm').map((r) => r.name),
    );
    const tablesAndViews = { tables: tableSet, views: viewSet };

    const colsRes = await client.query(`
      SELECT c.relname AS rel_name,
             a.attname AS col_name,
             a.atttypid AS type_oid,
             a.attnotnull AS not_null,
             (a.atthasdef OR a.attidentity <> '' OR a.attgenerated <> '') AS has_default,
             (a.attgenerated <> '') AS is_generated
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p', 'v', 'm')
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY c.relname, a.attname
    `);
    const colsByRel = new Map();
    for (const r of colsRes.rows) {
      if (!colsByRel.has(r.rel_name)) colsByRel.set(r.rel_name, []);
      colsByRel.get(r.rel_name).push(r);
    }

    const uniqueKeysRes = await client.query(`
      SELECT cl.relname AS table_name,
             array_agg(a.attname ORDER BY a.attname) AS cols
      FROM pg_constraint con
      JOIN pg_class cl ON cl.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace
      JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = ANY(con.conkey)
      WHERE n.nspname = 'public'
        AND con.contype IN ('p', 'u')
      GROUP BY cl.relname, con.conname
    `);
    const uniqueByTable = new Map();
    for (const r of uniqueKeysRes.rows) {
      if (!uniqueByTable.has(r.table_name)) uniqueByTable.set(r.table_name, new Set());
      const cols = Array.isArray(r.cols) ? r.cols : String(r.cols).replace(/^\{|\}$/g, '').split(',');
      uniqueByTable.get(r.table_name).add([...cols].sort().join(','));
    }

    const fksRes = await client.query(`
      SELECT con.conname AS fk_name,
             cl.relname AS table_name,
             array_agg(a.attname ORDER BY u.ord) AS columns,
             fcl.relname AS ref_table,
             array_agg(fa.attname ORDER BY u.ord) AS ref_columns
      FROM pg_constraint con
      JOIN pg_class cl ON cl.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace
      JOIN pg_class fcl ON fcl.oid = con.confrelid
      JOIN pg_namespace fn ON fn.oid = fcl.relnamespace
      JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS u(col_att, fcol_att, ord) ON true
      JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = u.col_att
      JOIN pg_attribute fa ON fa.attrelid = fcl.oid AND fa.attnum = u.fcol_att
      WHERE con.contype = 'f'
        AND n.nspname = 'public'
        AND fn.nspname = 'public'
      GROUP BY con.conname, cl.relname, fcl.relname
      ORDER BY cl.relname, con.conname, fcl.relname
    `);
    const fksByTable = new Map();
    for (const r of fksRes.rows) {
      if (!fksByTable.has(r.table_name)) fksByTable.set(r.table_name, []);
      const columns = Array.isArray(r.columns) ? r.columns : String(r.columns).replace(/^\{|\}$/g, '').split(',');
      const refColumns = Array.isArray(r.ref_columns) ? r.ref_columns : String(r.ref_columns).replace(/^\{|\}$/g, '').split(',');
      const isOneToOne = uniqueByTable.get(r.table_name)?.has([...columns].sort().join(',')) ?? false;
      fksByTable.get(r.table_name).push({
        foreignKeyName: r.fk_name,
        columns,
        isOneToOne,
        referencedRelation: r.ref_table,
        referencedColumns: refColumns,
      });
    }

    const procsRes = await client.query(`
      SELECT p.oid,
             p.proname AS name,
             p.proretset,
             p.prorettype,
             p.proargnames,
             p.proargtypes::oid[] AS arg_types,
             p.proallargtypes::oid[] AS all_arg_types,
             p.proargmodes::text[] AS arg_modes,
             p.pronargdefaults,
             pg_get_function_arguments(p.oid) AS arg_list_sql,
             p.prosrc AS body_src,
             EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') AS is_extension
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind IN ('f', 'p')
        AND p.prorettype <> 'trigger'::regtype
      ORDER BY p.proname, p.oid
    `);

    const lines = [];
    const push = (s = '') => lines.push(s);

    push('// Generated deterministically from supabase/migrations via scripts/database/generate-db-types.mjs');
    push('');
    push('export type Json =');
    push('  | string');
    push('  | number');
    push('  | boolean');
    push('  | null');
    push('  | { [key: string]: Json | undefined }');
    push('  | Json[]');
    push('');
    push('export type Database = {');
    push('  graphql_public: {');
    push('    Tables: {');
    push('      [_ in never]: never');
    push('    }');
    push('    Views: {');
    push('      [_ in never]: never');
    push('    }');
    push('    Functions: {');
    push('      graphql: {');
    push('        Args: {');
    push('          extensions?: Json');
    push('          operationName?: string');
    push('          query?: string');
    push('          variables?: Json');
    push('        }');
    push('        Returns: Json');
    push('      }');
    push('    }');
    push('    Enums: {');
    push('      [_ in never]: never');
    push('    }');
    push('    CompositeTypes: {');
    push('      [_ in never]: never');
    push('    }');
    push('  }');
    push('  public: {');

    // Tables
    push('    Tables: {');
    for (const rel of relsRes.rows.filter((r) => r.relkind === 'r' || r.relkind === 'p')) {
      const cols = colsByRel.get(rel.name) ?? [];
      const fks = fksByTable.get(rel.name) ?? [];
      push(`      ${quoteKey(rel.name)}: {`);
      push('        Row: {');
      for (const col of cols) {
        const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
        push(`          ${quoteKey(col.col_name)}: ${tsType}${col.not_null ? '' : ' | null'}`);
      }
      push('        }');
      push('        Insert: {');
      for (const col of cols) {
        if (col.is_generated) continue;
        const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
        const optional = !col.not_null || col.has_default;
        push(`          ${quoteKey(col.col_name)}${optional ? '?' : ''}: ${tsType}${col.not_null ? '' : ' | null'}`);
      }
      push('        }');
      push('        Update: {');
      for (const col of cols) {
        if (col.is_generated) continue;
        const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
        push(`          ${quoteKey(col.col_name)}?: ${tsType}${col.not_null ? '' : ' | null'}`);
      }
      push('        }');
      if (fks.length === 0) {
        push('        Relationships: []');
      } else {
        push('        Relationships: [');
        for (const fk of fks) {
          push('          {');
          push(`            foreignKeyName: ${JSON.stringify(fk.foreignKeyName)}`);
          push(`            columns: ${JSON.stringify(fk.columns)}`);
          push(`            isOneToOne: ${fk.isOneToOne}`);
          push(`            referencedRelation: ${JSON.stringify(fk.referencedRelation)}`);
          push(`            referencedColumns: ${JSON.stringify(fk.referencedColumns)}`);
          push('          },');
        }
        push('        ]');
      }
      push('      }');
    }
    push('    }');

    // Views
    push('    Views: {');
    for (const rel of relsRes.rows.filter((r) => r.relkind === 'v' || r.relkind === 'm')) {
      const cols = colsByRel.get(rel.name) ?? [];
      push(`      ${quoteKey(rel.name)}: {`);
      push('        Row: {');
      for (const col of cols) {
        const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
        push(`          ${quoteKey(col.col_name)}: ${tsType} | null`);
      }
      push('        }');
      if (rel.is_updatable) {
        push('        Insert: {');
        for (const col of cols) {
          const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
          push(`          ${quoteKey(col.col_name)}?: ${tsType} | null`);
        }
        push('        }');
        push('        Update: {');
        for (const col of cols) {
          const tsType = mapPgTypeToTs(typeMap.get(Number(col.type_oid)), enumNames, compositeNames, tablesAndViews);
          push(`          ${quoteKey(col.col_name)}?: ${tsType} | null`);
        }
        push('        }');
      }
      push('        Relationships: []');
      push('      }');
    }
    push('    }');

    // Functions (non-extension)
    const fnMap = new Map();
    for (const p of procsRes.rows) {
      if (p.is_extension) continue;
      if (!fnMap.has(p.name)) fnMap.set(p.name, []);
      fnMap.get(p.name).push(p);
    }

    push('    Functions: {');
    for (const [fnName, overloads] of [...fnMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const renderedOverloads = overloads.map((p) => {
        const allTypes = (p.all_arg_types && p.all_arg_types.length > 0 ? p.all_arg_types : p.arg_types) ?? [];
        const modes = p.arg_modes ?? allTypes.map(() => 'i');
        const names = p.proargnames ?? allTypes.map((_, i) => `arg_${i}`);

        const inArgs = [];
        const outCols = [];
        const bodyLower = String(p.body_src ?? '').toLowerCase();
        const argListLower = String(p.arg_list_sql ?? '').toLowerCase();
        for (let i = 0; i < allTypes.length; i += 1) {
          const mode = modes[i] ?? 'i';
          const argName = names[i] || `arg_${i}`;
          const oid = Number(allTypes[i]);
          const tsType = mapPgTypeToTs(typeMap.get(oid), enumNames, compositeNames, tablesAndViews);
          if (mode === 'i' || mode === 'b') {
            const nameLower = argName.toLowerCase();
            const nullablePattern = new RegExp(
              `(\\b${nameLower}\\s+default\\s+null\\b|\\b${nameLower}\\s+is\\s+(not\\s+)?null\\b|\\bcoalesce\\s*\\([^)]*\\b${nameLower}\\b|\\bnullif\\s*\\(\\s*${nameLower}\\b|::text,\\s*''\\)|\\b${nameLower}\\s+is\\s+distinct\\s+from\\b)`,
            );
            const nullableParamNames = /^(p_notes|p_reference|p_planned_start|p_planned_end|p_scrap_reason|p_rejection_reason|p_response|p_note)$/;
            const acceptsNull =
              (argListLower.includes(`${nameLower} `) &&
                (new RegExp(`\\b${nameLower}\\b[^,]*\\bdefault\\s+null\\b`).test(argListLower) ||
                  nullablePattern.test(bodyLower))) ||
              nullableParamNames.test(nameLower);
            inArgs.push({
              name: argName,
              tsType: acceptsNull && !tsType.includes('| null') ? `${tsType} | null` : tsType,
            });
          }
          if (mode === 'o' || mode === 'b' || mode === 't') {
            outCols.push({ name: argName, tsType });
          }
        }
        const defaultCount = Number(p.pronargdefaults ?? 0);
        const firstDefaultIdx = Math.max(0, inArgs.length - defaultCount);

        let returnsStr;
        let setofOptions = null;
        if (outCols.length > 0) {
          const rowFields = outCols
            .map((c) => `${quoteKey(c.name)}: ${c.tsType}`)
            .join('; ');
          returnsStr = p.proretset ? `{ ${rowFields} }[]` : `{ ${rowFields} }`;
        } else {
          const retInfo = typeMap.get(Number(p.prorettype));
          const baseRet = mapPgTypeToTs(retInfo, enumNames, compositeNames, tablesAndViews);
          if (retInfo && retInfo.nspname === 'public' && retInfo.typtype === 'c') {
            if (tablesAndViews.tables.has(retInfo.typname) || tablesAndViews.views.has(retInfo.typname)) {
              setofOptions = {
                from: '*',
                to: retInfo.typname,
                isOneToOne: !p.proretset,
                isSetofReturn: Boolean(p.proretset),
              };
            }
          }
          returnsStr = p.proretset ? `${baseRet}[]` : baseRet;
        }

        return { inArgs, firstDefaultIdx, returnsStr, setofOptions };
      });

      // Deduplicate identical signature strings
      const sigLines = [];
      const seenSig = new Set();
      for (const ov of renderedOverloads) {
        const argsBlock =
          ov.inArgs.length === 0
            ? 'Record<PropertyKey, never>'
            : `{ ${ov.inArgs
                .map((a, idx) => `${quoteKey(a.name)}${idx >= ov.firstDefaultIdx ? '?' : ''}: ${a.tsType}`)
                .join('; ')} }`;
        const key = `${argsBlock}=>${ov.returnsStr}`;
        if (!seenSig.has(key)) {
          seenSig.add(key);
          sigLines.push({ argsBlock, returnsStr: ov.returnsStr, setofOptions: ov.setofOptions });
        }
      }

      if (sigLines.length === 1) {
        const s = sigLines[0];
        push(`      ${quoteKey(fnName)}: {`);
        push(`        Args: ${s.argsBlock}`);
        push(`        Returns: ${s.returnsStr}`);
        if (s.setofOptions) {
          push('        SetofOptions: {');
          push(`          from: ${JSON.stringify(s.setofOptions.from)}`);
          push(`          to: ${JSON.stringify(s.setofOptions.to)}`);
          push(`          isOneToOne: ${s.setofOptions.isOneToOne}`);
          push(`          isSetofReturn: ${s.setofOptions.isSetofReturn}`);
          push('        }');
        }
        push('      }');
      } else {
        push(`      ${quoteKey(fnName)}:`);
        for (const s of sigLines) {
          push('        | {');
          push(`            Args: ${s.argsBlock}`);
          push(`            Returns: ${s.returnsStr}`);
          push('          }');
        }
      }
    }
    push('    }');

    // Enums
    push('    Enums: {');
    for (const e of enums) {
      if (e.labels.length === 1) {
        push(`      ${quoteKey(e.name)}: ${JSON.stringify(e.labels[0])}`);
      } else {
        push(`      ${quoteKey(e.name)}:`);
        for (let i = 0; i < e.labels.length; i += 1) {
          push(`        | ${JSON.stringify(e.labels[i])}`);
        }
      }
    }
    push('    }');

    // CompositeTypes
    push('    CompositeTypes: {');
    if (compositesMap.size === 0) {
      push('      [_ in never]: never');
    } else {
      for (const [compName, cols] of [...compositesMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        push(`      ${quoteKey(compName)}: {`);
        for (const col of cols) {
          const tsType = mapPgTypeToTs(typeMap.get(Number(col.col_type_oid)), enumNames, compositeNames, tablesAndViews);
          push(`        ${quoteKey(col.col_name)}: ${tsType}${col.not_null ? '' : ' | null'}`);
        }
        push('      }');
      }
    }
    push('    }');
    push('  }');
    push('}');
    push('');
    push('type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">');
    push('');
    push('type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]');
    push('');
    push('export type Tables<');
    push('  DefaultSchemaTableNameOrOptions extends');
    push('    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])');
    push('    | { schema: keyof DatabaseWithoutInternals },');
    push('  TableName extends (DefaultSchemaTableNameOrOptions extends {');
    push('    schema: keyof DatabaseWithoutInternals');
    push('  }');
    push('    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &');
    push('        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])');
    push('    : never) = never,');
    push('> = DefaultSchemaTableNameOrOptions extends {');
    push('  schema: keyof DatabaseWithoutInternals');
    push('}');
    push('  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &');
    push('      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {');
    push('      Row: infer R');
    push('    }');
    push('    ? R');
    push('    : never');
    push('  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &');
    push('        DefaultSchema["Views"])');
    push('    ? (DefaultSchema["Tables"] &');
    push('        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {');
    push('        Row: infer R');
    push('      }');
    push('      ? R');
    push('      : never');
    push('    : never');
    push('');
    push('export type TablesInsert<');
    push('  DefaultSchemaTableNameOrOptions extends');
    push('    | keyof DefaultSchema["Tables"]');
    push('    | { schema: keyof DatabaseWithoutInternals },');
    push('  TableName extends (DefaultSchemaTableNameOrOptions extends {');
    push('    schema: keyof DatabaseWithoutInternals');
    push('  }');
    push('    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]');
    push('    : never) = never,');
    push('> = DefaultSchemaTableNameOrOptions extends {');
    push('  schema: keyof DatabaseWithoutInternals');
    push('}');
    push('  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {');
    push('      Insert: infer I');
    push('    }');
    push('    ? I');
    push('    : never');
    push('  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]');
    push('    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {');
    push('        Insert: infer I');
    push('      }');
    push('      ? I');
    push('      : never');
    push('    : never');
    push('');
    push('export type TablesUpdate<');
    push('  DefaultSchemaTableNameOrOptions extends');
    push('    | keyof DefaultSchema["Tables"]');
    push('    | { schema: keyof DatabaseWithoutInternals },');
    push('  TableName extends (DefaultSchemaTableNameOrOptions extends {');
    push('    schema: keyof DatabaseWithoutInternals');
    push('  }');
    push('    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]');
    push('    : never) = never,');
    push('> = DefaultSchemaTableNameOrOptions extends {');
    push('  schema: keyof DatabaseWithoutInternals');
    push('}');
    push('  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {');
    push('      Update: infer U');
    push('    }');
    push('    ? U');
    push('    : never');
    push('  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]');
    push('    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {');
    push('        Update: infer U');
    push('      }');
    push('      ? U');
    push('      : never');
    push('    : never');
    push('');
    push('export type Enums<');
    push('  DefaultSchemaEnumNameOrOptions extends');
    push('    | keyof DefaultSchema["Enums"]');
    push('    | { schema: keyof DatabaseWithoutInternals },');
    push('  EnumName extends (DefaultSchemaEnumNameOrOptions extends {');
    push('    schema: keyof DatabaseWithoutInternals');
    push('  }');
    push('    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]');
    push('    : never) = never,');
    push('> = DefaultSchemaEnumNameOrOptions extends {');
    push('  schema: keyof DatabaseWithoutInternals');
    push('}');
    push('  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]');
    push('  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]');
    push('    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]');
    push('    : never');
    push('');
    push('export type CompositeTypes<');
    push('  PublicCompositeTypeNameOrOptions extends');
    push('    | keyof DefaultSchema["CompositeTypes"]');
    push('    | { schema: keyof DatabaseWithoutInternals },');
    push('  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {');
    push('    schema: keyof DatabaseWithoutInternals');
    push('  }');
    push('    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]');
    push('    : never) = never,');
    push('> = PublicCompositeTypeNameOrOptions extends {');
    push('  schema: keyof DatabaseWithoutInternals');
    push('}');
    push('  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]');
    push('  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]');
    push('    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]');
    push('    : never');
    push('');
    push('export const Constants = {');
    push('  graphql_public: {');
    push('    Enums: {},');
    push('  },');
    push('  public: {');
    push('    Enums: {');
    for (const e of enums) {
      push(`      ${quoteKey(e.name)}: [${e.labels.map((l) => JSON.stringify(l)).join(', ')}],`);
    }
    push('    },');
    push('  },');
    push('} as const');
    push('');

    return lines.join('\n');
  } finally {
    await db.cleanup();
  }
}

const generated = await generateDatabaseTypesSource();
if (checkOnly) {
  let existing = '';
  try {
    existing = await readFile(TARGET_PATH, 'utf8');
  } catch {
    console.error(`generate-db-types: missing ${TARGET_PATH}`);
    process.exit(1);
  }
  if (existing !== generated) {
    const trackedLines = existing.split('\n');
    const generatedLines = generated.split('\n');
    const limit = Math.min(trackedLines.length, generatedLines.length);
    let firstDifference = 0;
    while (firstDifference < limit && trackedLines[firstDifference] === generatedLines[firstDifference]) {
      firstDifference += 1;
    }
    console.error('generate-db-types: src/dal/types/database.generated.ts is out of date with supabase/migrations/*.sql.');
    console.error(`First difference at line ${firstDifference + 1} (tracked ${trackedLines.length} lines; generated ${generatedLines.length} lines).`);
    console.error(`tracked:   ${JSON.stringify(trackedLines[firstDifference] ?? '<EOF>')}`);
    console.error(`generated: ${JSON.stringify(generatedLines[firstDifference] ?? '<EOF>')}`);
    const mismatches = [];
    for (let i = 0; i < Math.max(trackedLines.length, generatedLines.length); i += 1) {
      if (trackedLines[i] !== generatedLines[i]) mismatches.push(i + 1);
    }
    console.error(`Total differing line positions: ${mismatches.length}`);
    console.error(`Differing line ranges: ${JSON.stringify(mismatches.reduce((ranges, line) => {
      const last = ranges[ranges.length - 1];
      if (last && line === last[1] + 1) last[1] = line;
      else ranges.push([line, line]);
      return ranges;
    }, []))}`);
    console.error(formatReplayDiagnostics());
    console.error('Run `node scripts/database/generate-db-types.mjs` only after reconciling the migration replay and commit the updated file.');
    process.exit(1);
  }
  console.log('generate-db-types: PASS — src/dal/types/database.generated.ts matches supabase/migrations/*.sql.');
  if (showDiagnostics) console.log(formatReplayDiagnostics());
} else {
  await writeFile(TARGET_PATH, generated, 'utf8');
  console.log(`generate-db-types: wrote ${TARGET_PATH} (${Buffer.byteLength(generated, 'utf8')} bytes).`);
  if (showDiagnostics) console.log(formatReplayDiagnostics());
}
