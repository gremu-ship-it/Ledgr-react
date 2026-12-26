/*
 * Controlled execution adapter for all historical database scripts.
 *
 * This suite does not rewrite product behavior to preserve obsolete assertions.
 * It runs each source serially through the local-only runner, records scripts
 * whose current contract still matches, and marks a known historical-contract
 * divergence BLOCKED until it has a deliberate R13 replacement.
 */
import { expect } from 'vitest';
import { Blocked, ObservedFailure, evidenceSuite } from './evidence';
import { legacyDatabaseScripts, runLegacyDatabaseScript } from './legacy-database-runner.mjs';

const test = evidenceSuite('legacy-database-ports');
const LAYER = 'isolated local adapter; one owned temporary PostgreSQL fixture per source; ephemeral loopback ports; no external database configuration';

type Contract = {
  name: string;
  id: string;
  expected: string;
  passMarker?: string;
  blockedBy?: RegExp;
  blockReason?: string;
};

const contracts: Contract[] = [
  {
    name: 'backfill_reconcile_inventory.test.js',
    id: 'LEGACY.PORT.BACKFILL-RECONCILE-INVENTORY',
    expected: 'The controlled local replay retains all 21 backfill/reconcile stock assertions.',
    passMarker: '21 passed, 0 failed',
  },
  {
    name: 'construction_projects_convergence.test.js',
    id: 'LEGACY.PORT.CONSTRUCTION-PROJECTS-CONVERGENCE',
    expected: 'The historical construction convergence scenario either proves its legacy partial-apply model or is explicitly held pending a current migration-shape port.',
    blockedBy: /(partial-apply cut marker|Manufacturing work orders not applied correctly|schema differs from a clean replay)/i,
    blockReason: 'Historical partial-apply markers and foreign-shape assumptions no longer match the current migration set; port the scenario before treating convergence assertions as release evidence.',
  },
  {
    name: 'cron_jobs_apply.test.js',
    id: 'LEGACY.PORT.CRON-JOBS-APPLY',
    expected: 'The controlled local replay retains all 14 cron deployment and activation assertions.',
    passMarker: '14 passed, 0 failed',
  },
  {
    name: 'cron_placeholder_sweep.test.js',
    id: 'LEGACY.PORT.CRON-PLACEHOLDER-SWEEP',
    expected: 'The controlled local replay retains all seven unprivileged cron-placeholder assertions.',
    passMarker: '7 passed, 0 failed',
  },
  {
    name: 'inventory_movement_integrity.test.js',
    id: 'LEGACY.PORT.INVENTORY-MOVEMENT-INTEGRITY',
    expected: 'The focused inventory migration retains source idempotency, non-negative balance, adjustment audit, and transfer-pair assertions.',
    passMarker: 'PASS: source idempotency, negative-balance rejection, adjustment audit reason, and atomic transfer pairing',
  },
  {
    name: 'paye_reference.test.js',
    id: 'LEGACY.PORT.PAYE-REFERENCE',
    expected: 'The controlled local replay retains all 10 PAYE reference-data and calculation assertions.',
    passMarker: '9.2 PAYE REFERENCE TESTS COMPLETE: 10 passed, 0 failed',
  },
  {
    name: 'phase10_2_subtype_repair.test.js',
    id: 'LEGACY.PORT.PHASE10_2-SUBTYPE-REPAIR',
    expected: 'The controlled local replay retains all eight fixed-asset subtype repair assertions.',
    passMarker: 'PHASE 10.2 SUBTYPE REPAIR TESTS: 8 passed, 0 failed',
  },
  {
    name: 'phase10_integrity.test.js',
    id: 'LEGACY.PORT.PHASE10-INTEGRITY',
    expected: 'The focused Phase 10 integrity checks use the current command-only financial posting path and retain their numbering, reconciliation, hostile-input, and stock assertions.',
    passMarker: 'PHASE 10 AUDIT TESTS: 11 passed, 0 failed',
  },
  {
    name: 'phase10_remediation.test.js',
    id: 'LEGACY.PORT.PHASE10-REMEDIATION',
    expected: 'The Phase 10 remediation holds on the current schema: amount_due is maintained by trigger and repaired by backfill, a GENERATED amount_due column installs no trigger and drops a leftover one from a partial apply, negative quantities and prices are refused database-side (23514 or the later 42501 posted-invoice guard), and journal numbers stay unique under concurrent allocation.',
    passMarker: 'PHASE 10 REMEDIATION TESTS',
  },
  {
    name: 'pos_sale_rpc.test.js',
    id: 'LEGACY.PORT.POS-SALE-RPC',
    expected: 'The POS sale behavior matrix uses the current retail-plan, terminal/branch, command-opened-shift, and plan-gated-sale contracts while retaining its ledger, stock, replay, customer, refusal, and close-boundary assertions.',
    passMarker: 'POST_POS_SALE RPC TESTS COMPLETE: 17 passed, 0 failed',
  },
  {
    name: 'post_financial_journal_source_uuid.test.js',
    id: 'LEGACY.PORT.POST-FINANCIAL-JOURNAL-SOURCE-UUID',
    expected: 'The historical source-id shape scenario either completes under current journal immutability/casting behavior or is explicitly held for a current-contract port.',
    blockedBy: /(command succeeded but should have failed|Cannot modify posted journal entry)/i,
    blockReason: 'Later journal casting and immutable-posted-entry rules supersede this held-back historical reproduction; recast the scenario against the current command contract.',
  },
  {
    name: 'posting_integrity_migrations.test.js',
    id: 'LEGACY.PORT.POSTING-INTEGRITY-MIGRATIONS',
    expected: 'The historical posting-integrity scenario either completes under current balance protections or is explicitly held for a current fixture port.',
    blockedBy: /inventory_balances.*chk_inventory_balances_on_hand_nonneg/i,
    blockReason: 'A legacy derived-UUID fixture now reaches current non-negative balance protection; retain the observed block until the scenario is rebuilt through valid stock commands.',
  },
  {
    name: 'profit_loss_reversal_filter.test.js',
    id: 'LEGACY.PORT.PROFIT-LOSS-REVERSAL-FILTER',
    expected: 'The focused P&L reversal-pair scenario retains its exclusion assertion without changing canonical trial-balance behavior.',
    passMarker: 'PASS: P&L-only RPC excludes linked reversal pairs while canonical trial balance remains unchanged',
  },
  {
    name: 'public_api_table_convergence.test.js',
    id: 'LEGACY.PORT.PUBLIC-API-TABLE-CONVERGENCE',
    expected: 'The controlled local replay retains all 17 legacy-public-API repair/convergence assertions.',
    passMarker: '17 passed, 0 failed',
  },
  {
    name: 'quick_save_rpc_source_uuid.test.js',
    id: 'LEGACY.PORT.QUICK-SAVE-SOURCE-UUID',
    expected: 'The current quick-save contract succeeds and links journals/stock correctly across TEXT → UUID → TEXT source-id shapes, with a reconnect/replan after each shape change.',
    passMarker: 'QUICK-SAVE SOURCE_ID UUID TESTS COMPLETE: 7 passed, 0 failed',
  },
  {
    name: 'rls_security.test.js',
    id: 'LEGACY.PORT.RLS-SECURITY',
    expected: 'The historical direct-DML role matrix either completes under current command-only/approval controls or is explicitly held for a command-level port.',
    blockedBy: /(invoice-approval-required|inventory-adjustment-source-required|row-level security policy)/i,
    blockReason: 'The legacy matrix asserts raw writes that current approval, source-audit, and command-only controls reject; replace direct-DML expectations with supported-command checks.',
  },
  {
    name: 'rpc_reconstruction.test.js',
    id: 'LEGACY.PORT.RPC-RECONSTRUCTION',
    expected: 'The historical RPC reconstruction scenario either completes against the current append-only audit model or is explicitly held for an audit-chain port.',
    blockedBy: /Audit log is immutable and append-only/i,
    blockReason: 'The historical audit-chain manipulation is rejected by current append-only audit enforcement; port the verification fixture to inspect, rather than mutate, the current chain.',
  },
  {
    name: 'stock_movement_balance_trigger.test.js',
    id: 'LEGACY.PORT.STOCK-MOVEMENT-BALANCE-TRIGGER',
    expected: 'The controlled production-shape and fresh-shape replays retain all 31 stock-balance trigger assertions.',
    passMarker: '31 passed, 0 failed',
  },
  {
    name: 'storage_reconstruction.test.js',
    id: 'LEGACY.PORT.STORAGE-RECONSTRUCTION',
    expected: 'The controlled local replay retains all eight reconstructed storage authorization assertions.',
    passMarker: '8B.4 STORAGE TESTS COMPLETE: 8 passed, 0 failed',
  },
  {
    name: 'anon_execute_sweep.test.js',
    id: 'LEGACY.PORT.ANON-EXECUTE-SWEEP',
    expected: 'With hosted function-default grants applied locally, anon executes only what the catalog-derived allowlist names and nothing else, the sweep grants anon no privilege it did not already hold, every allowlisted function anon already held still admits it, PUBLIC holds no EXECUTE on any ordinary function, every role in pg_roles keeps the effective access recorded immediately before the sweep (including a synthetic role whose only route was PUBLIC), the pre-sweep grants are persisted to ledgr_private.function_execute_rollback and remain unreadable to client roles, trigger functions hold no client grant yet seed_partner_feature_flags still fires, and a logged-out partner lookup by slug returns rows with no error.',
    passMarker: 'ANON EXECUTE SWEEP TESTS COMPLETE: 42 passed, 0 failed',
  },
  {
    name: 'anon_rpc_incident.test.js',
    id: 'LEGACY.PORT.ANON-RPC-INCIDENT',
    expected: 'With hosted function-default grants applied locally, set_user_business_access and diagnose_user_login refuse anon, PUBLIC and authenticated callers while service_role and platform admins still execute; the in-body caller guard (session_user) is exercised with EXECUTE deliberately granted; and sign-up, invitation acceptance, login and the partner read path still work.',
    passMarker: 'ANON RPC INCIDENT TESTS COMPLETE: 38 passed, 0 failed',
  },
  {
    name: 'bu_insert_self_drop.test.js',
    id: 'LEGACY.PORT.BU-INSERT-SELF-DROP',
    expected: 'With production\'s 11 business_users policies installed locally (5 repo + 6 production-only), the migration removes bu_insert_self, leaves the other 10 untouched, makes business_users_admin_write the only INSERT policy, and under that shape anon, a non-member and a low-role member cannot insert or update any membership while an owner still can; invite acceptance and business creation still work.',
    passMarker: 'BU INSERT SELF DROP TESTS COMPLETE: 32 passed, 0 failed',
  },
  {
    name: 'set_user_business_access_auth_role_guard.test.js',
    id: 'LEGACY.PORT.AUTH-ROLE-GUARD',
    expected: 'Replaying the corpus leaves set_user_business_access and diagnose_user_login with the auth.role() caller guard and session_user intact, byte-identical to production (read-only from hsuhuvuxfuufrlejsatw on 2026-12-08): after 20270205000000 the as-applied bodies, after 20270207000001 the refined pair; anon, authenticated and PUBLIC cannot execute either function; a service-role call is admitted; and a call whose role arrives only through the claims JSON is admitted too.',
    passMarker: 'AUTH ROLE GUARD TESTS COMPLETE',
  },
  {
    name: 'stock_balance_track_inventory_guard.test.js',
    id: 'LEGACY.PORT.STOCK-BALANCE-TRACK-INVENTORY',
    expected: 'The installed _ledgr_apply_stock_movement_balance body hashes to production\'s 2ec6d80f… (3831 chars) and carries the track_inventory guard; a product with track_inventory = true still gets a balance row whose on_hand and average cost move as before, while a product with track_inventory = false records its movement for audit with no inventory_balances row created on INSERT or DELETE and without disturbing another product\'s balance.',
    passMarker: 'STOCK BALANCE TRACK_INVENTORY TESTS COMPLETE: 11 passed, 0 failed',
  },
  {
    name: 'closed_period_payment.test.js',
    id: 'LEGACY.PORT.CLOSED-PERIOD-PAYMENT',
    expected: 'A payment dated inside a closed accounting period is refused at the table by trg_aa_period_lock (_ledgr_period_guard, keyed on payment_date) with 22023 and a period-closed message, while the same insert dated in an open period is accepted; re-dating an existing payment into the closed period is refused; and _ledgr_assert_period_open itself raises 22023 for a closed date and passes an open one.',
    passMarker: 'CLOSED PERIOD PAYMENT TESTS COMPLETE: 17 passed, 0 failed',
  },
  {
    name: 'cwbd_production_body.test.js',
    id: 'LEGACY.PORT.CWBD-PRODUCTION-BODY',
    expected: 'A database built from these migrations carries production\'s 15-role can_write_business_data (18 roles removed: cashier, manager, stock_clerk), which refuses master-data writes for all three on every table whose write policy calls it, while can_operate_pos still admits the cashier and manager to the till and stock/read paths stay open; a cashier completes a POS sale by EXECUTING the command, not by inference from a gate.',
    passMarker: 'CWBD PRODUCTION-BODY TESTS COMPLETE: 12 passed, 0 failed',
  },
  {
    name: 'read_view_isolation.test.js',
    id: 'LEGACY.PORT.READ-VIEW-ISOLATION',
    expected: 'With hosted public-schema default grants applied locally, business_members / v_asset_register / v_reorder_alerts are closed to anon+PUBLIC, business_members accepts no signed-in write, all three run as security_invoker with own-organisation and branch-scope rows only, the 12 business_members policies still gate manufacturing writes for members and refuse non-members, and login, a POS sale and a quick sale still work.',
    passMarker: 'VIEW ISOLATION TESTS COMPLETE: 51 passed, 0 failed',
  },
  {
    name: 'void_supplier_bill_command.test.js',
    id: 'LEGACY.PORT.VOID-SUPPLIER-BILL-COMMAND',
    expected: 'void_supplier_bill and supplier_bill_void_eligibility are executable by authenticated and service_role only, never PUBLIC or anon; the migration post-check is present and five injected breaks each raise while the repaired state passes; a member of another organisation gets byte-identical eligibility output for a real bill and a random UUID; viewer, row-backed-paid, receipt, short-stock and book-disagreement refusals each write nothing; an unpaid void posts one purchase mirror and returns the stock out at its original location and cost once both the movement ledger and the cached balance cover the document quantity, a Quick Expense void posts both mirrors, a replay returns already_processed without adding a row, a second client key cannot double-post, and an injected failure rolls back journals, stock, document state and audit.',
    passMarker: 'VOID SUPPLIER BILL TESTS COMPLETE',
  },
  {
    name: 'void_supplier_bill_resolver.test.js',
    id: 'LEGACY.PORT.VOID-SUPPLIER-BILL-RESOLVER',
    expected: 'Cash-or-bank is one shared rule, asserted account by account: an asset account flagged as a bank account or carrying 1110/1115/1125/1126 is cash, while 1100, 1120, 1131, 1132, 1140, 1150 and 1160 are not despite their 11 prefix, and a flagged EXPENSE account is not either; the helper is executable by neither anon nor authenticated. A Quick Expense receipt whose single journal credits inventory is refused as receipt_no_settlement and writes nothing, while the same document crediting cash, Airtel Money 1125 or a bank account the business added itself stays eligible. The purchase and the settlement each resolve to exactly one LIVE entry: a reversed original dated earlier than the live purchase is never resolved, two live purchase journals are refused as ambiguous_purchase and two live settlements as ambiguous_payment with the count in the message, one reversed plus one live settlement resolves the live one, and every refusal writes nothing. The Quick Expense void still posts exactly one mirror and every account nets to zero across the pair, authority, cross-organisation identity and the replay path are unchanged, and the migration post-check is present while seven injected breaks each raise with the message naming their own defect and the repaired state passes; and already_void is proven to take precedence over journal resolution, on a document whose only journal is reversed -- the shape 68 production receipts are in -- so a precedence regression shows up as a false "purchase journal is missing" rather than passing silently.',
    passMarker: 'VOID SUPPLIER BILL RESOLVER TESTS COMPLETE',
  },
  {
    name: 'reverse_invoice_payment_command.test.js',
    id: 'LEGACY.PORT.REVERSE-INVOICE-PAYMENT',
    expected: 'reverse_invoice_payment and invoice_payment_reversal_eligibility are executable by authenticated and service_role only, never PUBLIC or anon; the migration post-check is present and six injected breaks each raise while the repaired state passes, including one that catches a command that stops calling the #402 trusted bridge; a member of another organisation gets byte-identical eligibility output for a real invoice and for a random UUID; every role probe runs through SET SESSION AUTHORIZATION authenticator then SET ROLE; POS, unpaid, void, missing-journal, ambiguous-journal, bank-reconciled, amount_paid-disagreement and closed-period refusals each write nothing, and a reopened period accepts the same command; a reversal posts one mirror of the settlement journal that ties out per account, keeps the payment row, sets the reversal link, drops the payment from the active reader, recomputes amount_paid to zero and returns the invoice to sent, and a replay returns already_processed without adding a row while a second client key cannot double-post; and an injected failure rolls back the journal, the document state, the command row and the audit.',
    passMarker: 'REVERSE INVOICE PAYMENT TESTS COMPLETE',
  },
  {
    name: 'void_invoice_journal_resolution.test.js',
    id: 'LEGACY.PORT.VOID-JOURNAL-RESOLUTION',
    expected: 'The journal resolver and the gate that calls it agree with the REAL writer: a Quick Income sale created by save_quick_sale — with and without a tracked stock item — is eligible, the resolved sale is the receivables-debit entry and the resolved receipt is the cash-debit entry, and both balance. A sale crediting 4110 rather than 4112 and a receipt debiting the bank rather than cash both resolve. Two live sale journals, or two live receipts, are refused as ambiguous rather than resolved by LIMIT 1, while a reversed or draft journal is not counted as live. Missing journals are refused as missing_sale or missing_receipt. The command voids a real Quick Income sale end to end, each mirror ties out per account on the opposite side, the invoice becomes void with amount_paid cleared, stock returns to its original location, the same client key replays without posting and a fresh key is refused as already_void. The migration post-check catches a reinstated source_type receipt lookup, a volatile resolver, an anon EXECUTE and a withdrawn authenticated grant, and passes again once repaired. Cross-organisation output stays byte-identical and role probes run through SET SESSION AUTHORIZATION authenticator then SET ROLE. Cash-or-bank is decided by account shape rather than the is_bank_account flag, proven both ways: a mobile-money settlement to 1125 written by the real record_invoice_payment resolves as the receipt, and a credit to receivables debited to a flagged EXPENSE account does not resolve at all.',
    passMarker: 'VOID JOURNAL RESOLUTION TESTS COMPLETE',
  },
  {
    name: 'void_invoice_command.test.js',
    id: 'LEGACY.PORT.VOID-INVOICE-COMMAND',
    expected: 'void_invoice and invoice_void_eligibility are executable by authenticated and service_role only, never PUBLIC or anon; every role probe runs through SET SESSION AUTHORIZATION authenticator then SET ROLE; a member of another organisation gets byte-identical eligibility output for a real invoice and a random UUID; viewer, POS, row-backed-paid, missing-COGS, open-VAT-return and closed-period refusals each write nothing; a Quick Income void posts exactly three mirrors, one audit row and one idempotency row, cancels every original line per account, returns stock to the original location at the original cost, and a replay returns already_processed without adding a row; an injected failure rolls back journals, stock, document state and audit; and a competing client key on a locked invoice posts no partial mirrors.',
    passMarker: 'VOID INVOICE TESTS COMPLETE',
  },
  {
    name: 'void_invoice_after_reversal.test.js',
    id: 'LEGACY.PORT.VOID-INVOICE-AFTER-REVERSAL',
    expected: 'Void after reversal, decided by the owner and driven by the real writers. A journal-backed invoice created by create_invoice_with_lines, settled by record_invoice_payment and then reversed by reverse_invoice_payment is ELIGIBLE to void, and voiding it posts exactly ONE mirror of the sale: the reversal mirror and the settlement it mirrors are excluded from every journal role, so no second cash mirror can be posted. Every account the flow touched nets to zero. A builder invoice with no sale journal is voided HEADER-ONLY after its payment is reversed: one audit row, no journal, no stock movement, and the gate is proved to write nothing when asked. Two payments with one reversed is still refused as void_invoice:paid, with a message naming the way out. Quick Income written by save_quick_sale is unchanged: still quick_income, still two mirrors. A paid invoice with no journal and no payment rows is still refused as missing_sale. A replay of the same client key writes nothing. The migration post-check is present and seven injected breaks each raise, including a gate that counts reversed payments, a resolver that keeps reversal mirrors and a resolver that keeps the settlement of a reversed payment, while the repaired state passes and the bodies are restored byte for byte. Authority and cross-organisation identity are unchanged, the reversal command and the #402 bridge are untouched, and the POS correction commands still exist.',
    passMarker: 'VOID AFTER REVERSAL TESTS COMPLETE',
  },
  {
    name: 'dispatch_stock_transfer_atomically.test.js',
    id: 'LEGACY.PORT.DISPATCH-STOCK-TRANSFER-ATOMICALLY',
    expected: 'Dispatch is proved by the rows it writes, in BOTH column shapes, because it already works on production and cannot be justified by a failing report. One call writes exactly two movements: the source debited 4 as transfer_out and the destination credited 4 as transfer_in, each carrying the source average cost, the transfer id as source_id and transfer_id, source_type stock_transfer, and the dispatcher resolved by auth.uid() — including into created_by, which is uuid on production and text in the repository. The transfer is marked dispatched with a timestamp, both balances move 100->96 and 0->4, and a second dispatch of the same transfer adds no movements. The suite also asserts the premise it depends on: where stock_movements.source_id is uuid, v_uuid_columns is coalesce(...,true) and the text arm carrying created_by = v_actor uncast cannot run, so the same assertions must hold with the migration applied and with it skipped.',
    passMarker: 'RESULT production shape: 18 passed, 0 failed',
  },
  {
    name: 'employee_audit_body.test.js',
    id: 'LEGACY.PORT.EMPLOYEE-AUDIT-BODY',
    expected: 'The employee audit trigger function the repository installs already hashes to production\'s dfbdf9e4… (1971 bytes) without being replaced — measured by running the file of record and hashing what PostgreSQL stored, and pinned as a fact in 20270220000000, which defines no function and only asserts. The mechanism that made a one-byte divergence look real is recorded and asserted: the newline after the opening dollar quote is the body\'s first byte, so discarding it yields 97f72350… at 1970 bytes. The pin is then broken three times and required to refuse each break with the message naming it — one extra byte fails the hash check, a text resource id fails the type check even when the hash is made to agree, and a dropped trigger fails the attachment check — with the pinned state restored and re-asserted after each. Finally the trigger fires for INSERT, UPDATE and DELETE, writing one audit row per operation with the employee id in uuid-typed resource_id, the caller recorded server-side, the fixed five-key redaction applied (names and emails not redacted), and each row chained to its predecessor.',
    passMarker: 'EMPLOYEE AUDIT BODY TESTS COMPLETE: 43 passed, 0 failed',
  },
  {
    name: 'pos_under_fifteen_role_body.test.js',
    id: 'LEGACY.PORT.POS-UNDER-15-ROLE-BODY',
    expected: 'Under production\'s 15-role can_write_business_data, a cashier and a manager each run a full till session through the real commands -- open a shift, complete a sale with a tracked stock item and a cash tender, hold, list and resume an order, record a cash movement, close the shift -- and the correction rule holds role by role: owner/admin/manager correct directly, cashier, sales_manager, branch_manager and customer_service_rep need a live manager-authorised token, and a viewer or accountant holding a VALID token is refused 42501 with the token left unconsumed and still usable afterwards; a cashier cannot edit a product or tax setting, the PUBLIC reserve_next_document_number still refuses the cashier with 42501 while the internal one is unreachable by any client role, the till audit writer admits a cashier for pos_sale, pos_refund and pos_void only -- a cashier cannot write period_locked or journal_entry_reversed (42501) while the owner can -- and four concurrent tills reserve contiguous document numbers with no duplicates and no gaps.',
    passMarker: 'POS UNDER 15-ROLE BODY TESTS COMPLETE: 68 passed, 0 failed',
  },
  {
    name: 'audit_log_export.test.js',
    id: 'LEGACY.PORT.AUDIT-LOG-EXPORT',
    expected: 'The repository closes audit_log write access in the safe direction: audit_log_insert is created with check (false) so a replayed database matches production instead of relying on the platform template, the redundant audit_log_select policy is dropped because its predicate is user_has_role(...,\'auditor\') which is can_read_audit, verbatim, while audit_log_platform_admin_read is kept because a platform admin need not be a business member, and authenticated keeps SELECT with no write privilege. The lockdown is proved safe rather than assumed: every one of the 9 functions that inserts into audit_log is SECURITY DEFINER and owned by postgres, and after the revoke an audited write still succeeds as owner, admin, accountant and cashier, a viewer is still refused 42501, and even the owner cannot INSERT directly. Reads are unchanged for every role. The export is PAGED, because a set-returning export was truncated by PostgREST max_rows (1,000) in the only environment that matters: export_audit_log_head returns exactly ONE row -- true match count, id span, and a SHA-256 over every matching row -- so no transport ceiling can reach it, and export_audit_log_page returns keyset pages bounded by that head\'s watermark, refusing any page size above 1,000 with 22023 and refusing 0. Completeness is checked rather than assumed: 1,260+ rows download in full with received equal to declared, the recomputed digest equals the declared digest exactly, dropping a single row changes it, and a 1,000-row truncation of a larger export fails BOTH the count and the checksum -- so no file is written. A row inserted mid-export does not appear in the pages and the export still verifies. The superseded one-shot export_audit_log is gone. Every export helper is executable by authenticated and service_role and by neither anon nor PUBLIC, and a caller who may not read -- a cashier, or any role pointed at another business\'s log -- gets 42501 from the head and from a page rather than an empty export. Server-side filtering is preserved and a filter with no matches returns a zero count with a digest of the empty set rather than an error.',
    passMarker: 'AUDIT LOG EXPORT TESTS COMPLETE: 44 passed, 0 failed',
  },
  {
    name: 'approval_token_ttl.test.js',
    id: 'LEGACY.PORT.APPROVAL-TOKEN-TTL',
    expected: 'Approval tokens last 30 minutes at most and 15 minutes by default: a single shared policy function, _ledgr_approval_ttl_minutes, answers 15 for no argument or an explicit null, honours 1 through 30 exactly, and REFUSES 31, 45, 240 and 1440 with 22023 rather than clamping them -- because both minting functions return expires_at and a silent clamp puts a time on a supervisor\'s screen that nobody agreed to. The old four-hour window can no longer be minted by either request_pos_approval or request_pos_price_override, and the stored expiry, read from the row rather than the returned JSON, really is the number of minutes requested; a refused request writes no token row. The default token expires in 15 minutes. Gates, grants and rights are unchanged: a cashier may still ask, a viewer is still refused 42501, anon still cannot execute, authenticated can execute all three functions, and both minting functions are still SECURITY DEFINER. Neither function computes its own 240-minute ceiling any more.',
    passMarker: 'APPROVAL TOKEN TTL TESTS COMPLETE: 30 passed, 0 failed',
  },
  {
    name: 'pos_quick_sale_mixed_concurrency.test.js',
    id: 'LEGACY.PORT.POS-QUICK-SALE-MIXED-CONCURRENCY',
    expected: 'post_pos_sale and save_quick_sale reach the same invoice counter by different routes -- one through the internal _ledgr_reserve_pos_document_number, the other through the public reserve_next_document_number -- so the test that matters races them against each other rather than each against itself. Four till sales and four quick saves are issued in one concurrent batch and every one commits; no two share a document number ACROSS BOTH PATHS; the reservations form one contiguous run from the starting value with no gap and no repeat; the counter advances exactly once per sale; both paths drew from the single shared counter; every reserved number has exactly one invoice row; and every invoice from either path has a balanced journal entry.',
    passMarker: 'MIXED CONCURRENCY TESTS COMPLETE: 9 passed, 0 failed',
  },
  {
    name: 'list_audit_event_types.test.js',
    id: 'LEGACY.PORT.LIST-AUDIT-EVENT-TYPES',
    expected: 'list_audit_event_types(uuid) is SECURITY INVOKER and STABLE, refuses a caller who may not read that audit log with 42501 rather than an empty array, is executable by authenticated and service_role and not by anon, and returns every event_type present in a business with more than 1,000 audit rows -- where a 1,000-row fetch of the column finds fewer, which is the reason the function exists. authenticated holds SELECT on audit_log as production grants, which an invoker function needs, while RLS stays enabled so the grant widens nothing.',
    passMarker: 'LIST AUDIT EVENT TYPES TESTS COMPLETE: 32 passed, 0 failed',
  },
  {
    name: 'one_audit_event_writes.test.js',
    id: 'LEGACY.PORT.ONE-AUDIT-EVENT-WRITES',
    expected: 'After the full migration replay there is exactly ONE log_manual_audit_event, with the text signature, and the production-only uuid overload is gone; anon cannot execute it while authenticated and service_role can. The call the client actually makes — named notation, untyped literals, ids arriving as JSON strings — writes a row into uuid-typed audit_log.resource_id in the production shape, carrying the caller as a server-derived user_id, the user_email, an ip_address, an entry_hash and a prev_hash that links to its predecessor. Keys on the redaction list are masked while other content survives. A non-member is refused 42501 and a malformed resource id is refused 22023 rather than a driver-level 22P02. The POS sale, journal reversal and period close paths each reach the call and write their row in that shape, and every row this function writes links to the one before it.',
    passMarker: 'RESULT production shape: 24 passed, 0 failed',
  },
  {
    name: 'pos_sale_audit_inside_command.test.js',
    id: 'LEGACY.PORT.POS-SALE-AUDIT-INSIDE-COMMAND',
    expected: 'post_pos_sale writes its own pos_sale audit entry inside the sale transaction. A completed sale produces exactly one pos_sale row naming the invoice the command created and the number it reserved, resource_type invoices, the actor the cashier who posted, hash-chained to the row that actually preceded it; a replay appends no second entry; a rolled-back sale leaves none; an audit failure rolls the whole sale back (no invoice, line, stock movement or journal entry); four concurrent sales write four audit rows in one unbroken business-wide chain; a cashier posts it through post_pos_sale_plan_gated under the 15-role can_write_business_data body, and still cannot write a non-till audit event. _ledgr_pos_audit_entry and _ledgr_audit_append are definer-owned and not executable by authenticated or anon.',
    passMarker: 'POS SALE AUDIT TESTS COMPLETE: 39 passed, 0 failed',
  },
  {
    name: 'audit_chain_alignment_core_005.test.js',
    id: 'LEGACY.PORT.AUDIT-CHAIN-ALIGNMENT',
    expected: 'CORE-005 / CORE-007: proves global cutover watermark concurrency (EXCLUSIVE parent+audit_log lock drain before MAX(id) so no in-flight legacy write is mislabeled post-cutover), serializes all callable writers (log_table_change, _ledgr_audit_append, log_employee_audit_event via trg_aa_audit_lock_employees, void_invoice, void_supplier_bill, reverse_invoice_payment, update_business_operating_models, log_healthcare_audit_event, post_pos_sale_plan_gated) with two-connection lock-wait fork tests, strictly rejects post-cutover legacy hashes, and returns 4-outcome verification_status across production-shaped historical rows in both production (uuid) and repository (text) shapes.',
    passMarker: 'CORE-005 AUDIT CHAIN ALIGNMENT COMPLETE: 21 passed, 0 failed',
  },
  {
    name: 'view_reconstruction.test.js',
    id: 'LEGACY.PORT.VIEW-RECONSTRUCTION',
    expected: 'The reconstructed views behave: v_ar_ageing returns exactly the one open invoice in the 31-60 bucket with its contact and amount due (fixture dates are clock-relative, so the bucket cannot age out), the paid and draft invoices stay excluded, and v_reorder_alerts reports only products at or below their reorder level.',
    passMarker: '8B.2 VIEW FUNCTIONAL TESTS COMPLETE',
  },
  {
    name: 'workflow_accounting.test.js',
    id: 'LEGACY.PORT.WORKFLOW-ACCOUNTING',
    expected: 'The ported workflow and accounting replay passes all 16 checks including authoritative verify_audit_chain over trigger-written and command-written audit rows.',
    passMarker: '8B.5+8B.6 WORKFLOW & ACCOUNTING TESTS COMPLETE: 16 passed, 0 failed',
  },
];

/*
 * STRUCTURAL GUARD 1 — every standalone database script is registered.
 *
 * This used to be a bare equality check that threw during module load. A throw
 * during load does not fail the suite: run.mjs records HARNESS.EXECUTION as
 * BLOCKED and CI treated exit 2 as green, so for a day NOTHING in this file ran
 * and nine ports were broken behind a green tick. PR #410's merge dropped two
 * entries from this list -- the exact case this guard exists for -- and the
 * only signal was silence.
 *
 * It is now reported two ways, both loud: a module-load throw (so a developer
 * running vitest sees it immediately) AND a named outcome that cannot be
 * mistaken for a pass. Keep the throw; the point is that it is no longer the
 * ONLY signal.
 */
const discovered = legacyDatabaseScripts();
const registered = contracts.map(({ name }) => name).sort();
const registeredIds = contracts.map(({ id }) => id);
export const portManifestGaps = {
  unregistered: discovered.filter((name) => !registered.includes(name)),
  missing: registered.filter((name) => !discovered.includes(name)),
  duplicated: registered.filter((name, index) => registered.indexOf(name) !== index),
  // A duplicate ID is worse than a missing one: two contracts collapse into a
  // single outcome and the survivor silently takes the other's verdict.
  duplicatedIds: registeredIds.filter((id, index) => registeredIds.indexOf(id) !== index),
};
export const portManifestCovers = portManifestGaps.unregistered.length === 0
  && portManifestGaps.missing.length === 0
  && portManifestGaps.duplicated.length === 0
  && portManifestGaps.duplicatedIds.length === 0;
if (!portManifestCovers) {
  throw new Error(
    'Legacy database port manifest does not cover the current standalone database scripts: '
    + JSON.stringify(portManifestGaps),
  );
}

/*
 * STRUCTURAL GUARD 2 — zero executed ports is a failure, not a pass.
 *
 * Assertion #0 of this suite. If the loop below ever executes nothing (a
 * rename, an over-eager filter, a timeout swallowing every contract), this
 * fails rather than reporting an empty green run.
 */
test(
  {
    id: 'LEGACY.PORT.MANIFEST-COMPLETE',
    expected: `Every file in tests/database is registered exactly once in this manifest (${contracts.length} contracts, each with a unique id), and at least one port actually executes.`,
    source: 'tests/release/legacy-database-ports.test.ts',
    remediation: 'R13-LEGACY-PORT',
    layer: 'static manifest check over the working tree',
    productionVerificationRequired: false,
  },
  () => {
    expect(portManifestGaps.unregistered).toEqual([]);
    expect(portManifestGaps.missing).toEqual([]);
    expect(portManifestGaps.duplicated).toEqual([]);
    expect(portManifestGaps.duplicatedIds).toEqual([]);
    expect(contracts.length).toBeGreaterThan(0);
    expect(discovered.length).toBeGreaterThan(0);
    // The list the runner will iterate is the list we just validated.
    expect(discovered).toEqual(registered);
  },
);

const meta = (contract: Contract) => ({
  id: contract.id,
  expected: contract.expected,
  remediation: 'R13-LEGACY-PORT',
  source: `tests/release/legacy-database-runner.mjs; tests/database/${contract.name}`,
  layer: LAYER,
});

// Release evidence must remain safe to retain/upload, but a bare child-process
// exit code is not actionable when a controlled legacy replay fails on CI.
function safeHarnessDetail(output: string) {
  const line = output.split(/\r?\n/).find((value) => /(?:HARNESS ERROR|REPLAY FAIL)/i.test(value));
  if (!line) return null;
  return line
    .replace(/^.*?(?:HARNESS ERROR|REPLAY FAIL)\s*/i, '')
    .replace(/https?:\/\/\S+/gi, '<url>')
    .replace(/\/[A-Za-z0-9_./-]+/g, '<path>')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<uuid>')
    .replace(/['"][^'"]{0,120}['"]/g, '<quoted>')
    .replace(/\b[^\s@]+@[^\s@]+\b/g, '<email>')
    .replace(/\s+/g, ' ')
    .slice(0, 160)
    .trim() || null;
}

function safeLegacyFailure(name: string, result: { exitCode: number | null; signal: string | null; timedOut: boolean }, output: string) {
  if (result.timedOut) return `${name} exceeded its owned local replay timeout.`;
  if (result.signal) return `${name} stopped with signal ${result.signal}.`;
  if (/extension "(?:pg_cron|pg_net)" is not available/i.test(output)) {
    return `${name} could not load the runner's local pg_cron/pg_net platform-extension stubs.`;
  }
  // These legacy scripts print named, controlled assertions. Retain only the
  // first few FAIL lines (not stack traces or raw framework output) so a
  // failing port identifies its invariant instead of only its exit code.
  const safeOutput = output.replace(/\u001b\[[0-9;]*m/g, '');
  const assertionFailures = safeOutput.split(/\r?\n/)
    .filter((line) => /\bFAIL\s+/.test(line))
    .slice(0, 3)
    .map((line) => line.trim()
      .replace(/https?:\/\/\S+/gi, '<url>')
      .replace(/\/[A-Za-z0-9_./-]+/g, '<path>')
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<uuid>')
      .replace(/\b[^\s@]+@[^\s@]+\b/g, '<email>')
      .replace(/\s+/g, ' ')
      .slice(0, 180));
  if (assertionFailures.length) {
    return `${name} assertion failure(s): ${assertionFailures.join('; ')}`.slice(0, 360);
  }
  const diagnosticLines = safeOutput.split(/\r?\n/)
    .filter((line) => /HARNESS ERROR|Error:|SQLSTATE|TypeError|ReferenceError/i.test(line))
    .slice(0, 3)
    .map((line) => line.trim().replace(/\s+/g, ' ').slice(0, 160));
  if (diagnosticLines.length) return `${name} diagnostic: ${diagnosticLines.join('; ')}`.slice(0, 360);
  const sqlState = /\bcode:\s*'([0-9A-Z]{5})'/.exec(safeOutput)?.[1];
  if (sqlState) return `${name} failed during controlled local PostgreSQL harness setup (SQLSTATE ${sqlState}).`;
  const systemCode = /\b(EACCES|EADDRINUSE|ECONNREFUSED|ENOENT|ETIMEDOUT)\b/.exec(safeOutput)?.[1];
  if (systemCode) return `${name} failed during controlled local PostgreSQL harness setup (${systemCode}).`;
  const detail = safeHarnessDetail(safeOutput);
  if (detail) return `${name} failed during controlled local PostgreSQL harness setup (${detail}).`;
  if (/HARNESS ERROR/i.test(safeOutput)) return `${name} failed during controlled local PostgreSQL harness setup.`;
  return `${name} exited ${result.exitCode ?? 'without a status'} before its expected current-contract assertions (captured output: ${output.length} bytes).`;
}

for (const contract of contracts) {
  test(meta(contract), async () => {
    const result = await runLegacyDatabaseScript(contract.name, { timeout: 240_000 });
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.timedOut || result.signal) {
      throw new ObservedFailure(safeLegacyFailure(contract.name, result, output));
    }
    if (output.includes('require is not defined in ES module scope')) {
      throw new ObservedFailure(`${contract.name} was launched in ESM mode despite using CommonJS require().`);
    }

    if (result.exitCode === 0) {
      if (contract.passMarker && !output.includes(contract.passMarker)) {
        const summaries = output.split(/\r?\n/)
          .filter((line) => /\b\d+ passed, \d+ failed\b/.test(line))
          .slice(-2)
          .map((line) => line.trim().slice(0, 180));
        throw new ObservedFailure(
          contract.name + ' completed, but its expected pass marker was absent. Observed: ' +
          (summaries.join('; ') || 'no pass summary')
        );
      }
      return;
    }

    if (contract.blockedBy && contract.blockReason) {
      expect(output).toMatch(contract.blockedBy);
      throw new Blocked(contract.blockReason);
    }

    // A current-contract script expected to pass must not quietly become a
    // waiver merely because the historical process exits nonzero. Record only
    // a controlled diagnostic, never raw script output, in release evidence.
    throw new ObservedFailure(safeLegacyFailure(contract.name, result, output));
  });
}
