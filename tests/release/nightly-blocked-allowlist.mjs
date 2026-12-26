/*
 * Explicit, reviewable exceptions for scheduled release evidence.
 *
 * A scheduled run is green only while every entry below still produces an
 * explicit BLOCKED outcome and no additional outcome is BLOCKED. Resolved or
 * missing entries fail the schedule so this list cannot silently become stale.
 */
export const nightlyBlockedAllowlist = Object.freeze([
  'AI.BRANCH',
  'AUTH.expired-session',
  'AUTH.invalid-login',
  'AUTH.logout-revocation',
  'AUTH.valid-login',
  'BILLING.SERVER-QUOTA',
  'BRANCH.create',
  'BRANCH.cross-branch-admin',
  'BRANCH.customers',
  'BRANCH.financial',
  'BRANCH.inventory',
  'BRANCH.modify',
  'BRANCH.read',
  'BRANCH.reports',
  'LEGACY.PORT.CONSTRUCTION-PROJECTS-CONVERGENCE',
  'LEGACY.PORT.POST-FINANCIAL-JOURNAL-SOURCE-UUID',
  'LEGACY.PORT.POSTING-INTEGRITY-MIGRATIONS',
  'LEGACY.PORT.RLS-SECURITY',
  
  'OFFLINE.ACTOR-BINDING',
  'OFFLINE.BROWSER',
  'OFFLINE.CONFLICT',
  'OFFLINE.MULTITAB',
  'PRIV.INVITATION',
  'PRIV.MEMBERSHIP',
  'PRIV.PROFILE',
  'PRIV.RECOVERY',
  'R02.DEC-02.LEGITIMATE-PHONE-RECOVERY',
  'R02.PROVIDER-TOKEN.consumed',
  'R02.PROVIDER-TOKEN.expired',
  'R02.PROVIDER-TOKEN.identity-changed-after-issuance',
  'R02.PROVIDER-TOKEN.invalid',
  'R02.PROVIDER-TOKEN.malformed',
  'R02.PROVIDER-TOKEN.missing',
  'R02.PROVIDER-TOKEN.replay',
  'R02.PROVIDER-TOKEN.substituted',
  'R02.PROVIDER-TOKEN.valid-own-identity',
  'R02.RECOVERY.OTP.FUTURE-VALID-ALLOWS-RECOVERY',
  'R02.RECOVERY.OTP.SUBSTITUTED-TARGET-DENIED',
  'R02.RECOVERY.OTP.WRONG-DENIED',
  'R06.POS.STOCK.CONCURRENT',
  'R094.BROWSER.SERVER-REVALIDATION',
  'R094.BROWSER.SERVER-REVALIDATION.INVESTIGATION',
  'TENANT.A.storage',
  'TENANT.B.storage',
]);
