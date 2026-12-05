/**
 * Gate D / D1 — full-platform sensitivity classification inventory (qualification probe).
 *
 * D1 is the prerequisite sub-gate of Gate D (elevated data protection): before any
 * exposure probing (D2–D9) can be scoped, EVERY table and column in the replayed
 * schema must be classified by sensitivity. This probe boots the same disposable
 * embedded PostgreSQL 17.10 fixture as the release harness (full 239-migration
 * replay, read-only catalog queries — no business data written) and emits:
 *
 *   qualification/artifacts/D1-classification-inventory.json  (machine-readable, per-column)
 *   qualification/artifacts/D1-classification-inventory.md    (human-readable summary)
 *
 * CLASSIFICATION MODEL (name/type-pattern heuristics — documented limits below;
 * D2–D9 make the actual exposure determinations on top of this inventory):
 *
 *   PHI        clinical/health data. Table-name patterns (patient_*, clinical_*,
 *              prescription*, lab_*, dispensation*, medical_*, hospital_*, bed_*,
 *              radiology_*, healthcare_*, medication_*, insurance_claims,
 *              doctor_fee_*, triage/vitals/consultation/care_/admission/discharge/
 *              addenda/immunization…) OR ≥1 clinical column pattern
 *              (diagnosis, vitals, allergy, icd, specimen, dosage, clinical_role,
 *              patient_id/visit_id refs on non-core tables, …).
 *   CREDENTIAL secrets-bearing. Column patterns (password, secret, api_key, token,
 *              credential, private_key, salt, oauth, jwt, session_id…) or
 *              credential-surface tables (auth_*, *_tokens, webhook_*, user_sessions).
 *   FINANCIAL  money-movement/GL. Table patterns (invoice*, journal*, payment*,
 *              bank_*, chart_of_accounts, tax_*, payroll_*, subscription*, billing*,
 *              budget*, valuation*, retention*, pos_shift_closes, expense*, asset*,
 *              quote*, purchase*, forecast*) or ≥1 money column (amount, balance,
 *              tax_amount, unit_cost, currency…) on such tables.
 *   PII        personal identifiers. Column patterns (email, phone, national_id,
 *              passport, dob/date_of_birth, address, mrn, first/last_name, gender,
 *              next_of_kin) or PII-surface tables (contacts, customers, profiles,
 *              business_users, staff).
 *   OPERATIONAL everything else.
 *
 * Table class = highest severity among its columns (PHI > CREDENTIAL > FINANCIAL >
 * PII > OPERATIONAL). A column's class is recorded per column; a table's columns
 * keep their own classes (a FINANCIAL table may carry PII columns — both are listed).
 *
 * LIMITS (honest record, feeds D2–D9 scoping):
 *   - Name/type-pattern heuristics: free-text columns (notes, description,
 *     metadata jsonb) are NOT content-classified here; D3/D5 must sample content
 *     and D4 must inspect client persistence for PHI-in-free-text leakage.
 *   - jsonb/json columns are classified by their parent table + column name only.
 *   - Row contents are not read (schema-only inventory; zero business data touched).
 *
 * Context columns carried for D2 hand-off: relrowsecurity, relforcerowsecurity,
 * live policy count per table.
 *
 * Run: LEDGR_TEST_ENV=local npx vitest run --config qualification/probes/vitest.config.ts qualification/probes/d1-classification-inventory.test.ts
 * Evidence: stdout tee'd to qualification/artifacts/D1-classification-run.log
 */
import { beforeAll, afterAll, test, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createDatabaseFixture } from '../../tests/release/database.mjs';

type Row = Record<string, unknown>;
type Q = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }> };
type ClassificationColumn = {
  column: string;
  type: string;
  not_null: unknown;
  classification: ColClass;
  basis: string;
};
type InventoryTable = {
  table: string;
  kind: unknown;
  rls_enabled: unknown;
  force_rls: unknown;
  policy_count: number;
  classification: ColClass;
  column_count: number;
  columns: ClassificationColumn[];
};
let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let q: Q;

const PHI_TABLE = /^(patient|clinical|prescription|lab_order|lab_specimen|lab_result|dispensation|medical|hospital|bed_|radiology|healthcare|medication|insurance_claim|doctor_fee|triage|vitals|consultation|care_log|admission|discharge|addenda|immunization|allergy|treatment|anesthesia|pharmacy|clinic)/i;
// Regex-bug fix log (pre-artifact, probe-side): run 1 matched `disposal_proceeds` via a bare
// `proceed` alternative and `carried_forward` via bare `ward` inside "forWARD" — both are
// false positives on non-clinical columns; `proceed` removed, `ward` made explicit
// (ward_id/ward_name/ward_code/hospital_ward). Conservative over-matches intentionally KEPT
// and documented in gate-d.md (businesses.healthcare_tax_*, products.dosage_form,
// invoices.visit_id, *.clinical_role, webhook_deliveries table prefix).
const PHI_COLUMN = /(diagnos|vital|allerg|clinical|prescription|lab_result|specimen|dispens|medical_history|triage|acuity|icd[_-]|patient_id|visit_id|consultation|addenda|care_log|bed_alloc|admission|discharge|radiology|procedure_order|insurance_claim|healthcare|medical|hospital|ward_id|ward_name|ward_code|hospital_ward|pharmac|medication|dosage|treatment|anamnes|nurse|doctor|clinician|patient|symptom|temperature|blood_pressure|pulse|respiratory|weight_kg|height_cm)/i;
const CRED_TABLE = /^(auth_|.*_tokens?$|webhook_|user_sessions?$|api_credentials|service_accounts|oauth)/i;
// Round-3 disclosed widening (2026-12-04): added key_hash|key_prefix|signing_secret after
// the round-3 item-7 review found `api_keys.key_hash` (SHA-256 of the raw API key —
// supabase/functions/create-api-key/index.ts:65) classified OPERATIONAL by the v1 pattern.
// Narrow addition only; no existing match removed or tightened.
const CRED_COLUMN = /(password|passwd|secret|api_key|apikey|token|credential|private_key|public_key|salt|oauth|jwt|session_id|access_key|refresh|key_hash|key_prefix|signing_secret)/i;
const FIN_TABLE = /^(invoice|journal|payment|bank_|chart_of_accounts|accounts?_|tax_|payroll|salary|subscription|billing|budget|valuation|retention|pos_shift_clos|expense|asset|depreciat|quote|purchase_order|goods_receipt|forecast|gl_|ledger|cost_|wip|inventory_valuation|financial|revenue|discount|refund|credit_note|transfer_pricing)/i;
const FIN_COLUMN = /(amount|balance|total|price|cost|rate|tax|currency|subtotal|discount|vat|due|paid|qty_on_hand_value)/i;
const PII_TABLE = /^(contacts?|customers?|profiles?|business_users|staff|patients$)/i;
const PII_COLUMN = /(email|phone|national_id|passport|dob$|date_of_birth|address|mrn|first_name|last_name|middle_name|full_name|patient_name|gender|sex$|next_of_kin|emergency_contact|id_number)/i;

type ColClass = 'PHI' | 'CREDENTIAL' | 'FINANCIAL' | 'PII' | 'OPERATIONAL';
const rank: Record<ColClass, number> = { PHI: 5, CREDENTIAL: 4, FINANCIAL: 3, PII: 2, OPERATIONAL: 1 };

function classifyColumn(table: string, column: string, dataType: string): { cls: ColClass; basis: string } {
  if (PHI_TABLE.test(table)) return { cls: 'PHI', basis: `table name matches healthcare/clinical pattern` };
  if (PHI_COLUMN.test(column)) return { cls: 'PHI', basis: `column name matches clinical pattern` };
  if (CRED_TABLE.test(table)) return { cls: 'CREDENTIAL', basis: `table name matches credential-surface pattern` };
  if (CRED_COLUMN.test(column)) return { cls: 'CREDENTIAL', basis: `column name matches secret-bearing pattern` };
  if (FIN_TABLE.test(table)) return { cls: 'FINANCIAL', basis: `table name matches financial pattern` };
  if (FIN_COLUMN.test(column) && /(numeric|int|money)/.test(dataType)) return { cls: 'FINANCIAL', basis: `money column on operational table` };
  if (PII_TABLE.test(table)) return { cls: 'PII', basis: `table name matches PII-surface pattern` };
  if (PII_COLUMN.test(column)) return { cls: 'PII', basis: `column name matches personal-identifier pattern` };
  return { cls: 'OPERATIONAL', basis: `no sensitivity pattern matched` };
}

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client as unknown as Q;
  console.log(`[D1] fixture PG=${db.version} migrations replayed=${db.migrations?.length ?? '?'}`);
});
afterAll(async () => { if (db) await db.cleanup(); });

test('D1 — full-platform sensitivity classification inventory (188-table census reconciled)', async () => {
  // ── 1. Table census with RLS context (D2 hand-off) ─────────────────────────
  const tables = (await q.query(`
    select c.oid::regclass::text as name, c.relkind,
           c.relrowsecurity as rls_enabled, c.relforcerowsecurity as force_rls,
           obj_description(c.oid) as comment,
           (select count(*) from pg_policies p where p.tablename = c.relname and p.schemaname = n.nspname) as policy_count
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p','v','m')
    order by c.relkind, c.relname`)).rows;

  const relkinds: Record<string, number> = {};
  for (const t of tables) relkinds[t.relkind] = (relkinds[t.relkind] || 0) + 1;
  console.log('[D1] relkind breakdown:', JSON.stringify(relkinds));
  const baseTables = tables.filter((t) => t.relkind === 'r' || t.relkind === 'p');
  // Census of record (baseline.md A.5 / defects.md v1.2): 188 tables at the 7c6731d re-anchor.
  expect(baseTables.length, 'base-table census must match the 188-table register').toBe(188);

  // ── 2. Columns for base tables ─────────────────────────────────────────────
  const cols = (await q.query(`
    select c.relname as table_name, a.attname as column_name,
           format_type(a.atttypid, a.atttypmod) as data_type, a.attnotnull as not_null
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped
    order by c.relname, a.attnum`)).rows;

  const byTable = new Map<string, typeof cols>();
  for (const t of baseTables) byTable.set(t.name.split('.').pop()!, []);
  for (const col of cols) byTable.get(col.table_name)!.push(col);

  // ── 3. Classify every column; roll up table class ──────────────────────────
  const inventory: InventoryTable[] = [];
  const classCounts: Record<string, number> = { PHI: 0, CREDENTIAL: 0, FINANCIAL: 0, PII: 0, OPERATIONAL: 0 };
  const columnClassCounts: Record<string, number> = { ...classCounts };
  for (const t of baseTables) {
    const name = t.name.split('.').pop()!;
    const columns = (byTable.get(name) || []).map((col) => {
      const { cls, basis } = classifyColumn(name, col.column_name, col.data_type);
      columnClassCounts[cls]++;
      return { column: col.column_name, type: col.data_type, not_null: col.not_null, classification: cls, basis };
    });
    const tableCls = columns.reduce<ColClass>((acc, c) => (rank[c.classification] > rank[acc] ? c.classification : acc), 'OPERATIONAL');
    classCounts[tableCls]++;
    inventory.push({
      table: name, kind: t.relkind, rls_enabled: t.rls_enabled, force_rls: t.force_rls,
      policy_count: Number(t.policy_count), classification: tableCls, column_count: columns.length, columns,
    });
  }

  // ── 4. Sanity: the known PHI set must be found ─────────────────────────────
  const phiTables = inventory.filter((t) => t.classification === 'PHI').map((t) => t.table);
  for (const must of ['patients', 'patient_visits', 'clinical_consultations', 'prescriptions', 'lab_orders', 'dispensation_records', 'insurance_claims', 'clinical_consultation_addenda']) {
    expect(phiTables, `PHI set must include ${must}`).toContain(must);
  }
  console.log(`[D1] tables classified: ${JSON.stringify(classCounts)}`);
  console.log(`[D1] columns classified: ${JSON.stringify(columnClassCounts)}`);
  console.log(`[D1] PHI tables (${phiTables.length}): ${phiTables.join(', ')}`);
  const credHits = inventory.filter((t) => t.columns.some((c) => c.classification === 'CREDENTIAL'))
    .map((t) => `${t.table}(${t.columns.filter((c) => c.classification === 'CREDENTIAL').map((c) => c.column).join(',')})`);
  console.log(`[D1] tables with CREDENTIAL columns (${credHits.length}): ${credHits.join('; ')}`);

  // ── 5. Write artifacts ─────────────────────────────────────────────────────
  const stamp = new Date().toISOString();
  writeFileSync('qualification/artifacts/D1-classification-inventory.json', JSON.stringify({
    generated_at: stamp, engine: `embedded PostgreSQL ${db.version}`, migrations_replayed: db.migrations?.length ?? null,
    census: { base_tables: baseTables.length, relkinds }, methodology: 'name/type-pattern heuristics (see probe header); schema-only, zero business data read',
    class_counts: classCounts, column_class_counts: columnClassCounts, tables: inventory,
  }, null, 1));

  const md: string[] = [];
  md.push('# D1 — Sensitivity classification inventory (Gate D prerequisite)', '');
  md.push(`Generated: ${stamp} · engine: embedded PostgreSQL ${db.version} · migrations replayed: ${db.migrations?.length ?? '?'}`);
  md.push(`Census: **${baseTables.length} base tables** (relkind breakdown ${JSON.stringify(relkinds)}) — reconciles with the 188-table register (baseline.md A.5).`);
  md.push('', '## Method', '', 'Name/type-pattern heuristics per column (probe header documents every pattern and its limits); table class = highest severity among its columns. Schema-only inventory — **zero business data read**. Context columns (`rls_enabled`, `force_rls`, `policy_count`) carried for the D2 hand-off. Full per-column detail: `D1-classification-inventory.json`.', '');
  md.push('## Table counts by class', '', '| Class | Tables | Columns |', '| :-- | :-: | :-: |');
  for (const k of ['PHI', 'CREDENTIAL', 'FINANCIAL', 'PII', 'OPERATIONAL']) md.push(`| ${k} | ${classCounts[k]} | ${columnClassCounts[k]} |`);
  md.push('', `## PHI tables (${phiTables.length})`, '', phiTables.map((t) => `- \`${t}\``).join('\n'));
  md.push('', `## Tables carrying CREDENTIAL-class columns (${credHits.length})`, '', credHits.length ? credHits.map((t) => `- \`${t}\``).join('\n') : '- none', '');
  md.push('## Full table listing by class', '');
  for (const k of ['PHI', 'CREDENTIAL', 'FINANCIAL', 'PII', 'OPERATIONAL']) {
    const ts = inventory.filter((t) => t.classification === k);
    md.push(`### ${k} (${ts.length})`, '', ts.map((t) => `\`${t.table}\`${t.rls_enabled ? '' : ' ⚠no-RLS'}${t.force_rls ? ' (FORCE)' : ''} [policies:${t.policy_count}]`).join('\n'), '');
  }
  md.push('## D2–D9 hand-off notes', '', '- ⚠no-RLS markers above = tables with `relrowsecurity=false` (D2 sweep scope, cross-checked against the 10 known live zero-policy tables in defects.md §RLS-baseline).', '- Free-text/jsonb columns are NOT content-classified (D3/D4/D5 sample content).', '- CREDENTIAL-column tables feed K-series re-checks and D2 `EXECUTE`/grant audit.', '', '*Probe: `qualification/probes/d1-classification-inventory.test.ts` — read-only catalog queries on a disposable fixture.*');
  writeFileSync('qualification/artifacts/D1-classification-inventory.md', md.join('\n'));
  console.log('[D1] artifacts written: D1-classification-inventory.json + D1-classification-inventory.md');
}, 120000);