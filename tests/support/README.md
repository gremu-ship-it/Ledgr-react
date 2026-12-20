# tests/support

Shared, schema-independent test definitions. Nothing here starts a database;
these files describe what a local replay should look like.

## `production-shape.cjs`

The one definition of production's column shape, used by:

- all four command suites in `tests/database/` (`void_invoice_command`,
  `void_invoice_journal_resolution`, `void_supplier_bill_command`,
  `reverse_invoice_payment_command`), and
- the release profile, `tests/release/database.mjs`.

Before this file existed the shape was copied into each of the four suites and
partially into the release profile. Three copies of a measurement drift, and
these did: the per-suite tables were described as "41 differences" but held 52
entries, of which 7 were not differences and 8 real ones were missing.

### Why it is CommonJS

The four suites are CommonJS and the release profile is ESM. A `.cjs` file is
loadable from both — `require` there, `createRequire` here — and it keeps this
directory free of its own `type` setting.

The suites cannot use a relative path: `tests/release/legacy-database-runner.mjs`
copies CommonJS suites to a transient `.cjs` outside `tests/database`, so the
launcher passes the module as `LEDGR_LIVE_SHAPE_MODULE` (an absolute path, the
same technique as `LEDGR_PLATFORM_SHIM`). A suite run directly falls back to its
own location.

### The numbers

Measured read-only against production on 2026-12-10: 53 columns differ between
production and the repository schema across the tables the commands write.

| group | count | notes |
| --- | --- | --- |
| type differences | 14 | 12 applied, 2 pending |
| default differences | 39 | all real |
| carried-over no-ops | 7 | already identical; harmless, kept and labelled |
| **applied now** | **48** | 12 type + 36 default |
| **pending (`PHASE_TWO`)** | **5** | 1 type + 4 default |
| **total measured** | **53** | |

`journal_entries.status` is **applied**: the sale/receipt classifier in
`_ledgr_invoice_void_journals` reads it through `status::text`, so deferring it
would keep every void test one shape away from production.

The pending five are real differences held for the change that can attribute
them, and each blocker is recorded beside the list in `production-shape.cjs`.

`tests/ci/command-suite-profile.test.mjs` asserts every number in that table, so
none of them can drift without a deliberate edit.

### How to re-measure

1. Capture the repository shape (read-only, throwaway database):

   ```sh
   node scripts/database/schema-shape-probe.mjs > /tmp/repo-shape.json
   ```

2. Query production's `information_schema.columns` for the same tables,
   read-only, and compare. The eleven tables are listed in the probe's `TABLES`
   constant and in the profile test.

3. Update `TYPE`, `DEFAULTS`, `PHASE_TWO_TYPE`, `PHASE_TWO_DEFAULTS` and
   `CARRIED_NO_OPS`, then the counts in the profile test.

### The gap this cannot close

Production defines `invoices.amount_due` as `GENERATED ALWAYS AS
(total_amount - amount_paid) STORED`. The repository keeps it as a plain numeric
maintained by the `trg_invoices_sync_amount_due` trigger. They behave the same
for every legitimate write, so there is no difference to model — but assigning
the column is `428C9` on production and silently accepted locally.

A plain column cannot be converted into a generated one at replay time:
`ALTER TABLE … ALTER COLUMN … SET EXPRESSION` only replaces an **existing**
expression. Rebuilding the column would work, but `amount_due` is read by the AR
views, so a rebuild can fail for unrelated reasons and prove nothing.

The gap is covered statically: `command-suite-profile` parses the effective
(latest) function definition from `supabase/migrations` and fails if a command
assigns a column that `GENERATED_ELSEWHERE` lists. Historical migrations still
show the old assignments; the effective `reverse_invoice_payment` definition
omits `amount_due`, and `20270318000000_healthcare_claim_generated_amount_due_guard.sql`
keeps the settlement RPC from assigning it after `20270311000000` reintroduced
that write. The guard's `KNOWN` list stays empty, so no active generated-column
writer can be hidden behind an allowlist.
