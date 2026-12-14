import { numeric } from './employeeUtils';
import { operatorMessage, referenceCodeFor } from '@/dal/errors/RepositoryError';
import { createLogger } from '@/lib/logger';

const log = createLogger('PayRunCommands');

export function formatPayPeriod(value: unknown, locale: string): string {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric' }).format(date);
}

export function formatPayRunMoney(value: unknown, currency: string, locale: string): string {
  const amount = numeric(value);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'symbol',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** The pay-run actions whose failures are shown on screen. */
export type PayRunCommand = 'post' | 'calculate' | 'approve' | 'reverse';

/**
 * Each action keeps its own voice for the two outcomes, so the operator reads
 * which button failed, not a shared "something went wrong".
 */
const COMMAND_KEYS: Record<PayRunCommand, { refused: string; unexpected: string }> = {
  post: { refused: 'payroll.postRefused', unexpected: 'payroll.postFailedWithReference' },
  calculate: { refused: 'payroll.calculateRefused', unexpected: 'payroll.calculateFailedWithReference' },
  approve: { refused: 'payroll.approveRefused', unexpected: 'payroll.approveFailedWithReference' },
  reverse: { refused: 'payroll.reverseRefused', unexpected: 'payroll.reverseFailedWithReference' },
};

/**
 * Refusals that name a cause in words the operator can act on. These are
 * checked by message text, not SQLSTATE, because the server raises several of
 * them as constraint codes (23502/23514) that carry no safe instruction.
 */
function namedCause(message: string): { key: string; values?: Record<string, string> } | null {
  const expense = message.match(/Set an expense account on payroll component\s+(.+?)\s+before posting/i);
  if (expense) return { key: 'payroll.postMissingExpenseAccount', values: { component: expense[1] } };
  const liability = message.match(/Set a liability account on payroll component\s+(.+?)\s+before posting/i);
  if (liability) return { key: 'payroll.postMissingLiabilityAccount', values: { component: liability[1] } };
  const outsideBusiness = message.match(/Payroll component\s+(.+?)\s+points to an account outside this business/i);
  if (outsideBusiness) return { key: 'payroll.postInvalidComponentAccount', values: { component: outsideBusiness[1] } };
  const missingBands = message.match(/No PAYE tax bands are configured for fiscal year\s+(\d{4})/i);
  if (missingBands) return { key: 'payroll.postNoTaxBands', values: { year: missingBands[1] } };
  const deductions = message.match(/Deductions exceed gross pay for employee\s+(.+)/i);
  if (deductions) return { key: 'payroll.postDeductionsExceedGross', values: { employee: deductions[1] } };
  if (/Link an active bank account before posting payroll/i.test(message)) return { key: 'payroll.postMissingBankAccount' };
  if (/Pension Payable account/i.test(message)) return { key: 'payroll.postMissingPensionAccount' };
  if (/no included employees/i.test(message)) return { key: 'payroll.postNoEmployees' };
  return null;
}

/**
 * What a pay-run action shows when the server refuses, and what it must never
 * show. There are exactly two outcomes:
 *
 *   a refusal the server wrote for the operator (P0001 / 22023 / 55000)
 *     → shown as written, so the cause is named
 *   anything else (constraint text, column names, failing rows, driver errors)
 *     → the generic sentence plus a short reference code to quote
 *
 * A small set of causes the operator can fix themselves gets a dedicated
 * sentence first, so it never degrades into a pass-through or a reference.
 */
export function payRunErrorTranslation(
  command: PayRunCommand,
  error: unknown,
): { key: string; values?: Record<string, string> } {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const named = namedCause(message);
  if (named) return named;

  const shown = operatorMessage(error);
  const keys = COMMAND_KEYS[command];
  if (shown.kind === 'refusal') return { key: keys.refused, values: { reason: shown.message } };
  return { key: keys.unexpected, values: { reference: shown.reference } };
}

/** Posting keeps its previous entry point for the screens and tests that call it. */
export function payRunPostingErrorTranslation(error: unknown): { key: string; values?: Record<string, string> } {
  return payRunErrorTranslation('post', error);
}

/**
 * Mask the values inside one parenthesised group — `(a, b, c)` becomes `(…)` —
 * handling nested parentheses so a value that contains one cannot leak the
 * rest of the string. The group's opening bracket is at `open`.
 */
function maskParenthesised(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        if (i === open + 2 && text[open + 1] === '…') return text;
        return `${text.slice(0, open)}(…)${text.slice(i + 1)}`;
      }
    }
  }
  return text.slice(0, open) + '(…)';
}

/**
 * Details for the log, minus any row contents. PostgREST's details carry the
 * constraint or column names (which are useful) alongside the failing row's
 * values (`Failing row contains (…)`, `Key (col)=(value)`), which must never
 * leave the database. Names stay; values are masked.
 */
export function safeErrorDetails(details: string | null): string | null {
  if (!details) return details;
  let out = details;
  for (let guard = 0; guard < 10; guard += 1) {
    const match = /Failing row contains\s*\(/i.exec(out);
    if (!match) break;
    const masked = maskParenthesised(out, match.index + match[0].length - 1);
    if (masked === out) break;
    out = masked;
  }
  for (let guard = 0; guard < 10; guard += 1) {
    // Keep the column list in `Key (col1, col2)=`; mask the values after `=`.
    const match = /Key\s*\([^)]*\)\s*=\s*\(/i.exec(out);
    if (!match) break;
    const masked = maskParenthesised(out, match.index + match[0].length - 1);
    if (masked === out) break;
    out = masked;
  }
  return out;
}

/**
 * The raw database fields behind a failure, walked down the cause chain so the
 * wrapper a repository throws does not hide the PostgREST payload underneath.
 * These fields are for error tracking only — they may carry column names, and
 * a constraint's details can carry the whole failing row — so they never join
 * the sentence shown to the operator, and row values are stripped even from
 * the log.
 */
function rawErrorDetail(error: unknown): {
  code: string | null;
  message: string | null;
  details: string | null;
  hint: string | null;
} {
  const detail = { code: null as string | null, message: null as string | null, details: null as string | null, hint: null as string | null };
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current !== 'object') break;
    const candidate = current as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string') detail.code = candidate.code;
    if (typeof candidate.message === 'string') detail.message = candidate.message;
    if (typeof candidate.details === 'string') detail.details = candidate.details;
    if (typeof candidate.hint === 'string') detail.hint = candidate.hint;
    current = candidate.cause;
  }
  return detail;
}

/**
 * Translate a failed pay-run command for the screen AND report it to error
 * tracking. The reference logged is the same string the translation carries,
 * so the code the operator quotes is the code the tracker holds.
 */
export function reportPayRunError(
  command: PayRunCommand,
  error: unknown,
): { key: string; values?: Record<string, string> } {
  const translated = payRunErrorTranslation(command, error);
  const reference = translated.values?.reference ?? referenceCodeFor(error);
  const raw = rawErrorDetail(error);
  log.error(`Pay run ${command} failed (reference ${reference})`, {
    command,
    reference,
    code: raw.code,
    message: raw.message,
    details: safeErrorDetails(raw.details),
    hint: raw.hint,
  });
  return translated;
}
