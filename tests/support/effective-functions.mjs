/**
 * The EFFECTIVE definition of every function in the migration corpus, and the
 * value each statement writes into each column.
 *
 * WHY THIS EXISTS
 *
 * A later `CREATE OR REPLACE FUNCTION` supersedes an earlier one, so the only
 * definition that runs on production is the last one in version order. Reading
 * migrations by grep finds history as well as fact: the payroll commands that
 * carry a bad `::text` cast exist in three files, only one of which is live.
 *
 * The generated-column guard needed exactly this ("only the EFFECTIVE
 * definition matters"), and the actor-column guard needs it for the same
 * reason: the fix for a deployed function must be a NEW migration, never an
 * edit to the deployed one, so the guard has to look at the last definition
 * and not at the one it replaced.
 *
 * WHY IT PAIRS VALUES WITH COLUMNS
 *
 * The defect this serves is a value of the wrong type landing in a column:
 *
 *   INSERT INTO public.journal_entries (…, created_by) VALUES (…, auth.uid()::text)
 *   UPDATE public.journal_entries SET …, posted_by = auth.uid()::text
 *
 * `created_by` is uuid on production. A grep for `::text` cannot tell that
 * `v_run.id::text` is a legitimate `source_id` (text here, uuid there — also
 * wrong, and caught) from `v_note::text` going into a text column (correct).
 * So this pairs the i-th column with the i-th value expression, paren-aware,
 * and hands each pair to the caller with the place it came from.
 *
 * IT IS NOT A SQL PARSER
 *
 * It reads the hand-written PL/pgSQL in this corpus: `INSERT … (cols) VALUES
 * (exprs)[, (exprs)]…` and `UPDATE t SET col = expr[, …]`. Anything it cannot
 * pair is reported as `unpaired` rather than guessed at, so a shape it does not
 * understand becomes visible instead of silently invisible.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Remove `--` comments without touching the inside of a string literal. */
export function stripLineComments(sql) {
  let out = '';
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) { out += sql[i + 1]; i += 1; } else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

/** Split on top-level commas, ignoring commas inside parentheses or quotes. */
export function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote) {
        if (text[i + 1] === quote) { current += text[i + 1]; i += 1; } else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Read the balanced parenthesised group starting at `start` (which is `(`). */
function readGroup(text, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i += 1; else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(start + 1, i), end: i };
    }
  }
  return null;
}

/** The bare column name from `t.col`, `"col"`, or `public.t.col`. */
const bareColumn = (raw) => raw.trim().replace(/"/g, '').split('.').pop().trim();

/**
 * Every write of a column inside one function body.
 *
 * Returns `[{ table, column, expression, statement }]` where `expression` is
 * the value written, and `unpaired` holds INSERTs whose column/value counts
 * disagree — reported, never guessed at.
 */
export function writeSites(body) {
  const sql = stripLineComments(body);
  const sites = [];
  const unpaired = [];

  // ── INSERT INTO t (cols) VALUES (exprs)[, (exprs)] ────────────────────────
  for (const m of sql.matchAll(/insert\s+into\s+([\w."]+)\s*\(/gi)) {
    const table = bareColumn(m[1]);
    const columnsGroup = readGroup(sql, m.index + m[0].length - 1);
    if (!columnsGroup) continue;
    const columns = splitTopLevel(columnsGroup.inner).map(bareColumn);
    const after = sql.slice(columnsGroup.end + 1).match(/^\s*values\s*/i);
    if (!after) continue;
    let cursor = columnsGroup.end + 1 + after[0].length;
    // One or more `( … )` row groups.
    while (sql[cursor] === '(' || /\s/.test(sql[cursor] ?? '')) {
      if (/\s/.test(sql[cursor])) { cursor += 1; continue; }
      const row = readGroup(sql, cursor);
      if (!row) break;
      const values = splitTopLevel(row.inner);
      if (values.length !== columns.length) {
        unpaired.push({ table, columns: columns.length, values: values.length, at: `insert into ${table}` });
      } else {
        columns.forEach((column, i) => sites.push({
          table, column, expression: values[i], statement: `insert into ${table}`,
          offset: cursor,
        }));
      }
      cursor = row.end + 1;
      while (/\s/.test(sql[cursor] ?? '')) cursor += 1;
      if (sql[cursor] !== ',') break;
      cursor += 1;
      while (/\s/.test(sql[cursor] ?? '')) cursor += 1;
    }
  }

  // ── UPDATE t SET a = expr, b = expr ───────────────────────────────────────
  for (const m of sql.matchAll(/update\s+([\w."]+)\s+set\s+/gi)) {
    const table = bareColumn(m[1]);
    const start = m.index + m[0].length;
    // The assignment list ends at a top-level `where`/`from`/`returning`/`;`.
    let depth = 0;
    let quote = null;
    let end = sql.length;
    for (let i = start; i < sql.length; i += 1) {
      const ch = sql[i];
      if (quote) {
        if (ch === quote) {
          if (sql[i + 1] === quote) i += 1; else quote = null;
        }
        continue;
      }
      if (ch === "'" || ch === '"') { quote = ch; continue; }
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ';' && depth === 0) { end = i; break; }
      else if (depth === 0 && /^where\b|^from\b|^returning\b/i.test(sql.slice(i, i + 9))
        && !/[\w.]/.test(sql[i - 1] ?? '')) { end = i; break; }
    }
    for (const assignment of splitTopLevel(sql.slice(start, end))) {
      const eq = assignment.indexOf('=');
      if (eq < 0) continue;
      const column = bareColumn(assignment.slice(0, eq));
      const expression = assignment.slice(eq + 1).trim();
      if (!/^[\w."]+$/.test(column.replace(/"/g, ''))) continue;
      sites.push({ table, column, expression, statement: `update ${table}`, offset: start });
    }
  }

  return { sites, unpaired };
}

/**
 * Is this expression text where the column wants something else?
 *
 * `onProduction` is the production type of the column (`uuid`, `smallint`, …).
 * The answer is true when the expression explicitly produces text:
 *   - a trailing or inner `::text` cast,
 *   - a quoted string literal,
 *   - a text-returning function call,
 *   - string concatenation with `||`.
 * A bare `null` is not text (it is the null of whatever the column is).
 */
export function producesText(expression, onProduction = 'uuid') {
  const expr = expression.trim();
  if (!expr || /^null$/i.test(expr)) return false;

  // Already the production type: `x::uuid`, `nullif(y,'')::uuid`, `auth.uid()`.
  if (new RegExp(`::\\s*${onProduction}\\b`, 'i').test(expr)) {
    // …unless a later cast re-wraps it as text: `(x::uuid)::text`.
    return /::\s*text\b/i.test(expr);
  }
  if (/::\s*text\b/i.test(expr)) return true;
  if (/^\$?\$[\s\S]*\$?\$$/.test(expr) && /^'/.test(expr)) return true;
  if (/^'([^']|'')*'$/.test(expr)) return true;
  if (/\|\|/.test(expr)) return true;

  const TEXT_FUNCTIONS = [
    'lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim', 'replace', 'concat',
    'concat_ws', 'format', 'initcap', 'substring', 'substr', 'left', 'right',
    'md5', 'encode', 'to_char', 'to_hex', 'quote_ident', 'quote_literal',
    'quote_nullable', 'regexp_replace', 'split_part', 'array_to_string',
    'jsonb_extract_path_text', 'trim_scale',
  ];
  const head = expr.match(/^([a-z_][a-z0-9_]*)\s*\(/i);
  if (head && TEXT_FUNCTIONS.includes(head[1].toLowerCase())) {
    // `format('%s', …)` and friends return text; `to_char` returns text.
    return true;
  }
  return false;
}

/**
 * The shape-aware idiom, so it is not reported as a defect.
 *
 * A command that must work on an install where a column is still text writes:
 *
 *   IF coalesce(v_source_id_type, 'text') = 'uuid' THEN
 *     … VALUES (v_source_uuid)
 *   ELSE
 *     … VALUES (v_source_text)
 *   END IF;
 *
 * Each branch is correct for the shape it runs in. The guard's job is to catch
 * the value written where NO branch guards it, so a site whose enclosing block
 * selects on a shape variable is attributed to that shape and checked against
 * it instead of against the worst case.
 *
 * Returns `'uuid'` or `'text'` for a site inside such a branch, `null` outside
 * one. Only the immediately enclosing IF is considered: a nested shape test
 * would need its own reasoning, and reporting is better than guessing.
 */
export function shapeBranchAt(body, offset) {
  // writeSites() reports offsets after stripping line comments. Use the same
  // source representation here or a comment before a shape branch shifts the
  // offset and makes a valid UUID/TEXT split look unguarded.
  body = stripLineComments(body);

  // The idiom itself: `coalesce(<any shape variable>, 'text') = 'uuid'`.
  const IDIOM = /coalesce\(\s*[\w.]+\s*,\s*'text'\s*\)\s*=\s*'uuid'/gi;
  let idiom;
  while ((idiom = IDIOM.exec(body)) !== null) {
    // The IF that owns it is the nearest one before it.
    const head = body.slice(0, idiom.index);
    const ifAt = head.search(/\bIF\b(?![\s\S]*\bIF\b)/i);
    if (ifAt < 0) continue;
    const tokens = /\bIF\b|\bEND\s+IF\b|\bELSE\b/gi;
    tokens.lastIndex = ifAt;
    let depth = 0;
    let elseAbs = -1;
    let endAbs = -1;
    let token;
    while ((token = tokens.exec(body)) !== null) {
      if (/^END/i.test(token[0])) {
        depth -= 1;
        if (depth === 0) { endAbs = token.index; break; }
      } else if (/^IF$/i.test(token[0])) {
        depth += 1;
      } else if (depth === 1 && elseAbs < 0) {
        elseAbs = token.index;
      }
    }
    if (endAbs < 0) continue;
    if (offset > ifAt && offset < endAbs) {
      return elseAbs >= 0 && offset > elseAbs ? 'text' : 'uuid';
    }
  }
  return null;
}

/**
 * The declared type of every variable and parameter in a body.
 *
 * `v_actor text;` in the declare block and `p_resource_id text` in the
 * signature are the same fact: a name whose value is text. Resolving them is
 * what lets the guard see a text value that carries no cast — the payroll post
 * wrote `auth.uid()::text`, which names its own type, but
 * `log_manual_audit_event` wrote `p_resource_id`, which did not.
 */
export function declaredTypes(signature, body) {
  const types = new Map();
  const record = (block) => {
    // `text[]` and `character varying` must be resolved, not truncated to
    // their first word. `v_changed text[]` was recorded as `text`, so a bare
    // `v_changed` written into the text[]-typed audit_log.changed_fields was
    // reported as a text-into-typed defect. It was a false positive in the one
    // direction that matters: it would have justified "fixing" a correct write,
    // and it would equally have hidden a real array-into-uuid write.
    for (const m of block.matchAll(/(\w+)\s+(character\s+varying|text\[\]|uuid|text|varchar|smallint|integer|bigint|numeric|date|timestamptz|jsonb|boolean|inet)(?![a-z0-9_\[])/gi)) {
      types.set(m[1], m[2].toLowerCase().replace(/\s+/g, ' '));
    }
  };

  // PARAMETERS ARE NOT IN THE BODY.
  //
  // effectiveFunctions() returns `body` only, and PL/pgSQL bodies never repeat
  // their signature — so `p_resource_id text` was invisible here and
  // log_manual_audit_event's write into the uuid column silent-skipped. When no
  // signature is passed, take it from the body's own CREATE statement, which is
  // what the migration text actually contains.
  const from = signature ?? '';
  const createAt = from.search(/create\s+(?:or\s+replace\s+)?function/i);
  if (createAt >= 0) {
    const open = from.indexOf('(', createAt);
    let depth = 0;
    let close = -1;
    for (let i = open; i < from.length; i += 1) {
      if (from[i] === '(') depth += 1;
      else if (from[i] === ')') {
        depth -= 1;
        if (depth === 0) { close = i; break; }
      }
    }
    if (open >= 0 && close > open) record(from.slice(open + 1, close));
  }
  record(signature);
  // Locals: everything between `declare` and the matching `begin`.
  const declare = body.search(/\bdeclare\b/i);
  if (declare >= 0) {
    const begin = body.slice(declare).search(/\bbegin\b/i);
    record(body.slice(declare, declare + begin));
  }
  return types;
}

/**
 * Every public function's effective body, in version order.
 * `name` is unqualified (`post_pay_run`); later definitions replace earlier.
 */
export function effectiveFunctions(migrationDir) {
  const effective = new Map();
  const files = readdirSync(migrationDir).filter((n) => n.endsWith('.sql')).sort();
  for (const file of files) {
    const source = readFileSync(join(migrationDir, file), 'utf8');
    // ANY dollar-quote tag, not just `$$`.
    //
    // This matched only `AS $$ … $$` until 20270220000000, so every function
    // written with a named tag — `AS $function$ … $function$`, which is what
    // `pg_get_functiondef` emits and what 45 of this corpus's migration files
    // contain — was invisible to every guard built on this reader. The visible
    // consequence was that the typed-write guard carried a stale body of
    // log_employee_audit_event (the text-typed version its file of record
    // replaced in 20261222000000) and 71 functions were missing outright,
    // including medical, prescription-safety and stock-balance triggers.
    //
    // The tag is captured and required again at the close, because `$function$`
    // inside a `$$`-quoted body would otherwise end it early.
    for (const m of source.matchAll(
      /create\s+(?:or\s+replace\s+)?function\s+([\w.]+)([\s\S]*?)\bas\s+\$(\w*)\$([\s\S]*?)\$\3\$/gi,
    )) {
      // Keep the signature too: PL/pgSQL bodies never repeat their parameters,
      // so without it declaredTypes() cannot see `p_resource_id text` and a
      // parameter written into a typed column goes silently unchecked.
      effective.set(bareColumn(m[1].replace(/^public\./, 'public.')), {
        file,
        signature: m[0].slice(0, m[0].indexOf('as $', m[0].search(/\bas\s+\$/i))),
        body: m[4],
      });
    }
  }
  return effective;
}
