#!/usr/bin/env node
/**
 * Turn `npm audit --json` output into something a reviewer can act on.
 *
 * Used by two CI jobs, with deliberately different strictness:
 *
 *   audit-production  `--gate`  exit non-zero if anything at or above the
 *                              requested severity is present. `npm audit`
 *                              already sets its own exit code for that, so the
 *                              gate is that code; this script exists there to
 *                              print the reason in a readable form instead of a
 *                              wall of JSON.
 *
 *   audit-weekly                print a markdown table to the job summary and
 *                              exit 0. A report that fails a build gets muted;
 *                              a report that is read gets acted on.
 *
 * `npm audit` exits non-zero for findings, and its JSON is still valid, so the
 * caller captures the code separately (`set +e`, `|| true`) and passes the file
 * here.
 *
 * Output shape, per advisory: package, severity, vulnerable range, title, and
 * whether npm offers a fix — plus whether that fix is a semver-major, because
 * `npm audit fix` will silently decline those and the difference between "fix
 * available" and "fix available without a breaking change" is the whole
 * question when deciding what to do this week.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const gate = args.includes('--gate');
const file = args.find((a) => !a.startsWith('--'));

if (!file) {
  console.error('usage: audit-report.mjs <audit.json> [--gate]');
  process.exit(2);
}

/** Severity order, worst last: the report sorts by it. */
const ORDER = ['info', 'low', 'moderate', 'high', 'critical'];

function readAudit(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    // A missing file is not "no vulnerabilities" — npm never ran, or died
    // before writing. Say so rather than reporting a clean tree.
    return { missing: true, path };
  }
  try {
    return JSON.parse(text);
  } catch {
    return { malformed: true, path };
  }
}

/**
 * Flatten npm's nested `vulnerabilities` map into one row per advisory.
 *
 * npm's shape is a tree: `via` entries are either advisory objects (this
 * package's own advisories) or strings naming another vulnerable package
 * (inherited). Only the objects carry a title and a URL, so only those become
 * rows — otherwise the same advisory appears once per package that inherits it,
 * which inflates a six-advisory tree into twenty lines.
 */
function advisories(audit) {
  const rows = [];
  const seen = new Set();
  for (const [name, v] of Object.entries(audit.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via === 'string') continue;
      const key = `${via.url}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fix = v.fixAvailable;
      const fixKind = fix === false || fix === undefined
        ? 'none'
        : (fix.isSemVerMajor ? 'breaking' : 'available');
      rows.push({
        name,
        severity: v.severity ?? via.severity ?? 'unknown',
        range: v.range ?? '',
        title: via.title ?? '',
        url: via.url ?? '',
        fix: fixKind,
      });
    }
  }
  return rows.sort((a, b) => ORDER.indexOf(b.severity) - ORDER.indexOf(a.severity)
    || a.name.localeCompare(b.name));
}

/**
 * Make one value safe inside a markdown table cell.
 *
 * Three separate passes, and the order matters: a backslash has to be escaped
 * before the pipe it might precede, or `\|` becomes `\\|` and renders as two
 * characters rather than a pipe. Newlines flatten, because a raw one ends the
 * table row.
 */
function cell(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

const audit = readAudit(file);

if (audit.missing) {
  console.error(`audit report: ${file} was not produced; npm audit did not run`);
  process.exit(gate ? 1 : 0);
}
if (audit.malformed) {
  console.error(`audit report: ${file} is not valid JSON; npm audit output was truncated or empty`);
  process.exit(gate ? 1 : 0);
}

const counts = audit.metadata?.vulnerabilities ?? {};
const rows = advisories(audit);

if (gate) {
  const bad = rows.filter((r) => r.severity === 'high' || r.severity === 'critical');
  if (bad.length === 0) {
    console.log('audit: no high or critical advisories in shipped dependencies');
    process.exit(0);
  }
  // stderr, so it is visible even when stdout is captured for a summary.
  console.error(`audit: ${bad.length} high/critical advisor${bad.length === 1 ? 'y' : 'ies'} in shipped dependencies`);
  for (const r of bad) {
    console.error(`  ${r.severity.toUpperCase()} ${r.name} ${r.range}`);
    console.error(`    ${r.title}`);
    console.error(`    ${r.url}`);
    console.error(`    fix: ${r.fix}`);
  }
  console.error('\nRun `npm audit fix` for a non-breaking update, or the backlog row for a breaking one.');
  process.exit(1);
}

const total = ['critical', 'high', 'moderate', 'low', 'info']
  .filter((s) => counts[s])
  .map((s) => `${counts[s]} ${s}`)
  .join(', ');

console.log(`**${total || 'no advisories'}** (${file})`);
console.log('');
if (rows.length === 0) {
  console.log('_No advisories._');
  process.exit(0);
}
console.log('| package | severity | vulnerable | advisory | fix |');
console.log('| --- | --- | --- | --- | --- |');
for (const r of rows) {
  console.log(`| \`${r.name}\` | ${r.severity} | \`${cell(r.range)}\` | [${cell(r.title)}](${r.url}) | ${r.fix} |`);
}
