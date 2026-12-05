# Local-harness feasibility for the 47 reviewed release BLOCKED records

**Recorded:** 2026-12-04 UTC

**Scope:** the 47 IDs in `tests/release/nightly-blocked-allowlist.mjs`, after `CORE-005` moved out of release BLOCKED accounting into its own strict expected-failure contract.
**Evidence basis:** local disposable PostgreSQL/Chromium capabilities and the post-D local release run (`1103 PASS / 0 FAIL / 47 BLOCKED`, exit 2). The committed nightly verifier accepted all 47 reviewed IDs and the separate CORE-005 contract observed its required audit-chain failure.

## Reading this inventory

- **Yes** means the current local harness can execute a meaningful probe using its real local engine. A current policy escape or a failed old fixture is still a result, not a PASS.
- **Yes — contract/ACL prerequisite** means the engine can run the probe without cloud access once the stated product contract or deployed least-privilege ACL representation is recorded. No placeholder command, blanket grant, or invented policy is authorized.
- **No** means the actual required provider/runtime/capability is absent; a mock is not a substitute.
- A listed **Gate** is a future execution schedule only. This record starts no gate, performs no product change, and does not alter the 47-ID nightly allowlist.

The requested Gate B/D scheduling is explicit below. The one migration-identity record is retained for Gate C because moving it to an unrelated gate would weaken its meaning.

| # | BLOCKED ID | Local harness can execute? | Reason / future disposition | Gate schedule |
|---:|---|---|---|---|
| 1 | `AI.BRANCH` | **No** | The local Edge shim can run, but there is no approved durable branch-assignment and field-permission contract to test. Do not invent one. | Product design prerequisite; then D5/H3 as appropriate. |
| 2 | `AUTH.expired-session` | **No** | Requires a real isolated GoTrue/Auth session lifecycle and JWT expiry. | External Auth harness. |
| 3 | `AUTH.invalid-login` | **No** | Requires real credential validation by Auth. | External Auth harness. |
| 4 | `AUTH.logout-revocation` | **No** | Requires real session/token revocation by Auth. | External Auth harness. |
| 5 | `AUTH.valid-login` | **No** | Requires real login issuance and identity lifecycle. | External Auth harness. |
| 6 | `BILLING.SERVER-QUOTA` | **Yes — contract prerequisite** | Embedded PostgreSQL can execute concurrent server commands, but the canonical entitlement/approval command is not approved or implemented. Gate B must run it after that command is defined; it must not substitute a client limit. | **B.3** server-side quota + financial/usage atomicity. |
| 7 | `BRANCH.create` | **Yes** | The local RLS fixture can demonstrate the documented A1→A2 writer-policy escape and later prove its refusal after any approved policy reshape. | **D2/D3** branch IDOR/write matrix. |
| 8 | `BRANCH.cross-branch-admin` | **Yes** | Local RLS can exercise the sealed terminal-admin subset and the open branch/location admin path. | **D2/D8** privileged branch-administration matrix. |
| 9 | `BRANCH.customers` | **Yes** | Local RLS can exercise the org-wide contacts escape directly. | **D2/D3** customer-object isolation matrix. |
| 10 | `BRANCH.financial` | **Yes** | Local RLS can exercise org-wide journal/view visibility. | **D2/D8** financial read matrix. |
| 11 | `BRANCH.inventory` | **Yes** | Local PostgreSQL can exercise A2 inventory read/move attempts by an A1-assigned actor. | **D2** inventory-location/stock policy matrix. |
| 12 | `BRANCH.modify` | **Yes** | Local RLS can exercise the documented A1→A2 update escape. | **D2/D3** write matrix. |
| 13 | `BRANCH.read` | **Yes** | Local RLS can compare the sealed till family with org-wide core-table reads. | **D2/D3** read matrix. |
| 14 | `BRANCH.reports` | **Yes** | Local PostgreSQL can prove the POS-report denial and enumerate general report behavior; a signed row-scope contract remains required before claiming app-wide isolation. | **D2/D8** report access matrix. |
| 15 | `LEGACY.PORT.CONSTRUCTION-PROJECTS-CONVERGENCE` | **Yes** | The owned legacy runner already executes it; its old partial-apply fixture needs a current migration-shape port. | **C.4** migration replay identity (not misfiled into B/D). |
| 16 | `LEGACY.PORT.PHASE10-REMEDIATION` | **Yes** | The runner executes it locally; replace obsolete mutable-invoice/removable-column setup with the current financial contract. | **B.3** current financial/GL fixture port. |
| 17 | `LEGACY.PORT.POST-FINANCIAL-JOURNAL-SOURCE-UUID` | **Yes** | The runner executes it locally; recast it against current immutable-posted-entry and source-ID behavior. | **B.3** journal invariant port. |
| 18 | `LEGACY.PORT.POSTING-INTEGRITY-MIGRATIONS` | **Yes** | The runner executes it locally; use valid stock commands rather than the old derived-UUID setup. | **B.3** stock/GL atomicity port. |
| 19 | `LEGACY.PORT.RLS-SECURITY` | **Yes** | The runner executes it locally; replace direct-DML expectations with supported-command authorization checks. | **D2/D8** command-level role matrix. |
| 20 | `LEGACY.PORT.RPC-RECONSTRUCTION` | **Yes** | The runner executes it locally; inspect the append-only audit contract rather than mutating it. | **B.3** audit/financial integrity port. |
| 21 | `LEGACY.PORT.VIEW-RECONSTRUCTION` | **Yes** | The runner executes it locally; make the ageing dates clock-relative. | **B.3** financial reporting view port. |
| 22 | `OFFLINE.ACTOR-BINDING` | **Yes** | Local production modules already expose provenance/actor gates; a Gate D probe must exercise same-actor, cross-actor, and unverifiable queue records against real browser storage. | **D4** client-persistence/identity-bound queue probe. |
| 23 | `OFFLINE.BROWSER` | **Yes** | The repository now has a real Chromium + service-worker harness; the old fake-IndexedDB-only limitation is not a reason to omit a browser lifecycle probe. | **D4** real-browser close/reopen/service-worker probe. |
| 24 | `OFFLINE.CONFLICT` | **Yes — contract prerequisite** | Browser/local storage mechanics are available, but conflict resolution and a generic queue-update operation need an approved product contract. | **D4** after the conflict policy is recorded. |
| 25 | `OFFLINE.MULTITAB` | **Yes** | Real Chromium, IndexedDB, BroadcastChannel, and the lease module are available; use two pages with distinct claimant identities rather than relying only on fake-IDB unit tests. | **D4** two-tab lease/ownership probe. |
| 26 | `PRIV.INVITATION` | **No** | Requires real identity evidence, invitation lifecycle, and Auth/DB integration. | Isolated Auth + database integration harness. |
| 27 | `PRIV.MEMBERSHIP` | **Yes — ACL prerequisite** | PostgreSQL/RLS is available. The exact effective deployed `business_users` UPDATE grant must be represented least-privilege in the local fixture before testing self-promotion refusal; do not grant-all. | **D2** membership escalation probe. |
| 28 | `PRIV.PROFILE` | **Yes — ACL prerequisite** | PostgreSQL/RLS is available. Represent the exact benign profile-column UPDATE grant, then assert privileged-column refusal; do not add a synthetic broad grant. | **D2** profile privilege-escalation probe. |
| 29 | `PRIV.RECOVERY` | **No** | Requires Auth Admin authority and an approved verified-phone recovery contract. | Isolated Auth/Admin harness after design approval. |
| 30 | `R02.DEC-02.LEGITIMATE-PHONE-RECOVERY` | **No** | No phone-possession challenge exists. | Approved SMS/OTP capability and Auth harness. |
| 31 | `R02.PROVIDER-TOKEN.consumed` | **No** | Provider token lifecycle requires real isolated Auth. | Isolated Auth harness. |
| 32 | `R02.PROVIDER-TOKEN.expired` | **No** | Provider expiry semantics require real isolated Auth. | Isolated Auth harness. |
| 33 | `R02.PROVIDER-TOKEN.identity-changed-after-issuance` | **No** | Provider identity binding requires real isolated Auth. | Isolated Auth harness. |
| 34 | `R02.PROVIDER-TOKEN.invalid` | **No** | Provider token validation requires real isolated Auth. | Isolated Auth harness. |
| 35 | `R02.PROVIDER-TOKEN.malformed` | **No** | Provider parsing/validation requires real isolated Auth. | Isolated Auth harness. |
| 36 | `R02.PROVIDER-TOKEN.missing` | **No** | Provider recovery endpoint semantics require real isolated Auth. | Isolated Auth harness. |
| 37 | `R02.PROVIDER-TOKEN.replay` | **No** | Provider single-use semantics require real isolated Auth. | Isolated Auth harness. |
| 38 | `R02.PROVIDER-TOKEN.substituted` | **No** | Provider subject binding requires real isolated Auth. | Isolated Auth harness. |
| 39 | `R02.PROVIDER-TOKEN.valid-own-identity` | **No** | Provider-issued valid-token recovery requires real isolated Auth. | Isolated Auth harness. |
| 40 | `R02.RECOVERY.OTP.FUTURE-VALID-ALLOWS-RECOVERY` | **No** | No authorized SMS/OTP issue, delivery, rate-limit, or replay-protection capability exists. | Approved SMS/OTP implementation + Auth harness. |
| 41 | `R02.RECOVERY.OTP.SUBSTITUTED-TARGET-DENIED` | **No** | Same missing OTP/phone-possession capability. | Approved SMS/OTP implementation + Auth harness. |
| 42 | `R02.RECOVERY.OTP.WRONG-DENIED` | **No** | Same missing OTP/phone-possession capability. | Approved SMS/OTP implementation + Auth harness. |
| 43 | `R06.POS.STOCK.CONCURRENT` | **Yes** | `createSecondClient` already enables a real two-connection final-unit race (`r06-concurrent-2c`); the single-client limitation in the older record is stale. Keep the historical ID BLOCKED until its own evidence is deliberately reconciled, not by relabeling it silently. | **B.3** stock valuation/GL atomicity: run the true two-connection probe and reconcile the stale record. |
| 44 | `R094.BROWSER.SERVER-REVALIDATION` | **No** | Chromium is local, but the required browser-to-real PostgREST/GoTrue/Edge backend is not. A hand-written HTTP bridge is not evidence. | Docker/official Supabase local stack or approved real backend harness. |
| 45 | `R094.BROWSER.SERVER-REVALIDATION.INVESTIGATION` | **No** | The investigation already establishes the same missing genuine API/Auth layer and exact prerequisites. | Same as row 44. |
| 46 | `TENANT.A.storage` | **Yes — ACL prerequisite** | Local storage schema/policy probe is available. Represent the exact effective `business_users` read grant/policy path so the own-object positive control works; do not add a blanket grant. | **D2/D6** storage object RLS probe. |
| 47 | `TENANT.B.storage` | **Yes — ACL prerequisite** | Same local storage capability and least-privilege requirement as A, with the reverse tenant direction. | **D2/D6** storage object RLS probe. |

## Gate B/D worklist

**Gate B:** `BILLING.SERVER-QUOTA`; `R06.POS.STOCK.CONCURRENT`; `LEGACY.PORT.PHASE10-REMEDIATION`; `LEGACY.PORT.POST-FINANCIAL-JOURNAL-SOURCE-UUID`; `LEGACY.PORT.POSTING-INTEGRITY-MIGRATIONS`; `LEGACY.PORT.RPC-RECONSTRUCTION`; and `LEGACY.PORT.VIEW-RECONSTRUCTION`.

**Gate D:** all eight `BRANCH.*` records; `LEGACY.PORT.RLS-SECURITY`; `OFFLINE.ACTOR-BINDING`, `OFFLINE.BROWSER`, `OFFLINE.CONFLICT`, and `OFFLINE.MULTITAB`; `PRIV.MEMBERSHIP`; `PRIV.PROFILE`; `TENANT.A.storage`; and `TENANT.B.storage`.

**Gate C only:** `LEGACY.PORT.CONSTRUCTION-PROJECTS-CONVERGENCE` remains a migration-identity/convergence item.

At Gate execution, each focused probe must produce fresh local evidence and retain a `PASS`, `FAIL`, or `BLOCKED` result honestly. No row is removed from the committed nightly allowlist merely because it is now scheduled; removal follows a reviewed evidence change only.
