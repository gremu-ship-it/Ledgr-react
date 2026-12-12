export abstract class RepositoryError extends Error {
  public readonly resource: string;
  public override readonly cause?: unknown;
  constructor(message: string, resource: string, cause?: unknown) {
    super(message);
    this.name = this.constructor.name;
    this.resource = resource;
    this.cause = cause;
  }
}
export class NotFoundError extends RepositoryError {
  constructor(resource: string, id: string, cause?: unknown) {
    super(
      // Under RLS a row the caller may not read comes back as zero rows, not
      // as an error, so this message covers both "absent" and "forbidden".
      // Say so, rather than sending people to look for a row that is present.
      `${resource} with id "${id}" was not found, or you do not have permission to view it.`,
      resource,
      cause,
    );
  }
}
export class ValidationError extends RepositoryError {
  constructor(
    resource: string,
    message: string,
    cause?: unknown,
    options?: { includeResource?: boolean },
  ) {
    super(
      options?.includeResource === false ? message : `Validation failed for ${resource}: ${message}`,
      resource,
      cause,
    );
  }
}

/** The concise message shown when the server refuses an outbound stock movement. */
export const INSUFFICIENT_STOCK_MESSAGE = 'Not enough stock is available for this sale or transfer.';

/**
 * A stock denial is still a validation error, but database constraint names
 * and failing-row values are implementation details, not useful instructions
 * for a till or warehouse user.
 */
export class InsufficientStockError extends ValidationError {
  constructor(resource: string, cause?: unknown) {
    super(resource, INSUFFICIENT_STOCK_MESSAGE, cause, { includeResource: false });
  }
}

const STOCK_ON_HAND_CONSTRAINT = 'chk_inventory_balances_on_hand_nonneg';

type ErrorLike = {
  code?: unknown;
  message?: unknown;
  details?: unknown;
  hint?: unknown;
  cause?: unknown;
};

/**
 * Recognise the stock invariant even when a service has wrapped the original
 * PostgREST error in another Error. The original object remains available as
 * `cause` for logging and diagnostics; only the user-facing text is reduced.
 */
export function isInsufficientStockError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current && !seen.has(current)) {
    seen.add(current);

    if (current instanceof InsufficientStockError) return true;
    if (typeof current === 'string') {
      return current.includes(STOCK_ON_HAND_CONSTRAINT);
    }
    if (typeof current !== 'object') return false;

    const candidate = current as ErrorLike;
    const text = [candidate.message, candidate.details, candidate.hint]
      .filter((part): part is string => typeof part === 'string')
      .join(' ');
    const code = typeof candidate.code === 'string' ? candidate.code : null;

    if (text.includes(STOCK_ON_HAND_CONSTRAINT) && (!code || code === '23514')) {
      return true;
    }
    current = candidate.cause;
  }

  return false;
}

export class UnauthorizedError extends RepositoryError {
  constructor(resource: string, message = 'Not authorized.', cause?: unknown) {
    super(`${resource}: ${message}`, resource, cause);
  }
}
export class DatabaseError extends RepositoryError {
  constructor(resource: string, message: string, cause?: unknown) {
    super(`Database error in ${resource}: ${message}`, resource, cause);
  }
}
/** Thrown when a method is not applicable for a given table (e.g. softDelete on append-only tables). */
export class UnsupportedOperationError extends RepositoryError {
  constructor(resource: string, operation: string) {
    super(`${operation}() is not supported on '${resource}'.`, resource);
  }
}
export function toRepositoryError(resource: string, error: unknown): RepositoryError {
  const err = error as { code?: string; message?: string; details?: string } | null;
  const message = err?.message ?? 'Unknown error';
  const code = err?.code;
  if (code === '23514' && isInsufficientStockError(error)) {
    // Keep the raw PostgREST payload as `cause` for logs and support while
    // exposing only the action-relevant message to the user.
    return new InsufficientStockError(resource, error);
  }

  if (code === '23505' || code === '23503' || code === '23514')
    // PostgREST splits a constraint violation into message ("…violates check
    // constraint chk_…") and details ("Failing row contains (…)"). Preserve
    // both for constraints that do not have a dedicated user-facing message.
    return new ValidationError(
      resource,
      err?.details ? `${message} — ${err.details}` : message,
      error,
    );
  // 22023 (invalid_parameter_value), P0001, and 55000
  // (object_not_in_prerequisite_state) are how SECURITY DEFINER commands
  // reject a domain rule — an unbalanced journal, a closed period, or a
  // document-controlled journal reversal. Those sentences are written for the
  // operator, so surface them verbatim instead of wrapping them in
  // "Database error in …".
  if (code === '22023' || code === 'P0001' || code === '55000')
    return new ValidationError(resource, message, error, { includeResource: false });
  if (code === 'PGRST116') return new NotFoundError(resource, 'unknown', error);
  if (code === '42501' || code === 'PGRST301' || code === '401' || code === '403')
    return new UnauthorizedError(resource, message, error);
  return new DatabaseError(resource, message, error);
}

/**
 * What the operator is shown when a command refuses, and what they are not.
 *
 * The server writes two very different kinds of message, and they were being
 * treated alike:
 *
 *   an operator-written refusal — `RAISE EXCEPTION 'Link an active bank account
 *   before posting payroll.'` with ERRCODE 22023 / P0001 / 55000. It is written
 *   for the person clicking the button, names the cause, and is safe to show.
 *
 *   a driver or constraint message — `column "created_by" is of type uuid but
 *   expression is of type text`, `Failing row contains (…)`, `duplicate key
 *   value violates unique constraint "…"`. It is not addressed to them, it can
 *   carry row contents, and showing it teaches nobody anything: the payroll post
 *   that failed on production showed "Could not post the pay run" and hid a
 *   one-line bug behind it.
 *
 * The rule, in one place so both payroll screens obey it:
 *
 *   refusal  → the server's sentence, as written
 *   anything else → the caller's generic text plus a short reference code the
 *                   operator can quote, and which we can find in the logs
 */
export type OperatorMessage =
  | { kind: 'refusal'; message: string }
  | { kind: 'unexpected'; reference: string };

/** The SQLSTATEs a SECURITY DEFINER command uses for a domain refusal. */
const REFUSAL_CODES = new Set(['P0001', '22023', '55000']);

/**
 * Both spellings PostgREST uses: the code, or the message text when a wrapper
 * has already flattened the error. A refusal never begins with "Database error
 * in …", which is how this module wraps everything else.
 */
export function isOperatorRefusal(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current === 'object') {
      const candidate = current as { code?: unknown; cause?: unknown };
      if (typeof candidate.code === 'string' && REFUSAL_CODES.has(candidate.code)) return true;
      current = candidate.cause;
    } else {
      break;
    }
  }
  return false;
}

/**
 * A short, quotable code. It is derived, not random, so the same failure shows
 * the same code twice and support can search for it.
 */
export function referenceCodeFor(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current !== 'object') break;
    const candidate = current as { code?: unknown; resource?: unknown; message?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string') parts.push(candidate.code);
    if (typeof candidate.resource === 'string') parts.push(candidate.resource);
    if (typeof candidate.message === 'string') parts.push(candidate.message);
    current = candidate.cause;
  }
  const seed = parts.join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(-6);
}

/**
 * The message to show, and the raw text to keep for logs — never the other way
 * round.
 */
export function operatorMessage(error: unknown): OperatorMessage {
  if (isOperatorRefusal(error)) {
    const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? '');
    // A refusal is always a sentence from the server; if it did not survive to
    // this point, fall back rather than show an empty alert.
    if (message.trim() && !/^Database error in /.test(message)) {
      return { kind: 'refusal', message: message.trim() };
    }
  }
  return { kind: 'unexpected', reference: referenceCodeFor(error) };
}
