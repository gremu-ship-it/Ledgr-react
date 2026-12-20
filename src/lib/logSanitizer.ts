import type { Event } from '@sentry/react';

const REDACTED = '[redacted]';
const REDACTED_SQL = '[SQL details redacted]';
const REDACTED_STRUCTURED_DATA = '[structured data redacted]';

type UnknownRecord = Record<string, unknown>;

const SENSITIVE_KEY_PARTS = [
  'password',
  'secret',
  'token',
  'authorization',
  'cookie',
  'email',
  'phone',
  'mobile',
  'address',
  'name',
  'birth',
  'dob',
  'diagnos',
  'patient',
  'medical',
  'health',
  'ssn',
  'nationalid',
  'taxid',
  'iban',
  'accountnumber',
  'creditcard',
  'cardnumber',
];

const RAW_PAYLOAD_KEYS = new Set([
  'body',
  'cause',
  'data',
  'params',
  'parameters',
  'payload',
  'query',
  'querytext',
  'record',
  'records',
  'requestbody',
  'responsebody',
  'row',
  'rows',
  'sql',
  'sqlquery',
  'sqltext',
  'stack',
  'statement',
  'values',
]);

const SQL_STATE_CODE = /^[0-9A-Z]{5}$/i;
const POSTGREST_CODE = /^PGRST\d{3,}$/i;
const SAFE_DIAGNOSTIC_CODE = /^[A-Z][A-Z0-9_-]{1,31}$/i;
const SQL_STATEMENT = /\b(?:SELECT\s+[\s\S]+?\s+FROM\b|INSERT\s+INTO\b|UPDATE\s+[^\s]+\s+SET\b|DELETE\s+FROM\b|WITH\s+(?:RECURSIVE\s+)?[\w"]+\s+AS\s*\(|ALTER\s+TABLE\b|CREATE\s+(?:TABLE|FUNCTION|INDEX|VIEW|POLICY)\b|DROP\s+(?:TABLE|FUNCTION|INDEX|VIEW|POLICY)\b|TRUNCATE\s+TABLE\b|GRANT\s+[A-Z]+\b|REVOKE\s+[A-Z]+\b)/i;
const SQL_MARKER = /\b(?:internal\s+query|query\s+text|query|sql|statement)\s*(?:is\s*)?[:=]\s*/i;
const EMAIL = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /(?<![A-Za-z0-9])(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]\d{4}(?!\d)/g;
const SOCIAL_SECURITY_NUMBER = /\b\d{3}-\d{2}-\d{4}\b/g;
const CREDIT_CARD_NUMBER = /(?<!\d)(?=\d{1,4}[ -]\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const BEARER_TOKEN = /\bBearer\s+\S+/gi;
const JWT = /\b(?:eyJ[A-Za-z0-9_-]{5,}\.){2}[A-Za-z0-9_-]{5,}\b/g;

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

function isCodeKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return normalized === 'code' || normalized.endsWith('code') || normalized === 'sqlstate';
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null;
}

function readProperty(value: unknown, key: string): unknown {
  if (!isRecord(value)) return undefined;
  try {
    return value[key];
  } catch {
    return undefined;
  }
}

function safeDiagnosticCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim();
  if (!SQL_STATE_CODE.test(code) && !POSTGREST_CODE.test(code) && !SAFE_DIAGNOSTIC_CODE.test(code)) return undefined;
  return code.toUpperCase();
}

/** Return a database/transport diagnostic code without retaining the raw error object. */
export function getDiagnosticCode(value: unknown): string | undefined {
  const seen = new Set<unknown>();
  const pending: unknown[] = [value];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!isRecord(current) || seen.has(current)) continue;
    seen.add(current);

    const code = safeDiagnosticCode(readProperty(current, 'code'));
    if (code) return code;

    pending.push(readProperty(current, 'cause'), readProperty(current, 'error'));
  }

  return undefined;
}

function hasDatabaseErrorFields(value: unknown): boolean {
  return ['details', 'hint', 'schema', 'table', 'column', 'constraint', 'position', 'internalQuery']
    .some((key) => readProperty(value, key) !== undefined);
}

function inspectError(value: unknown): { code?: string; isDatabaseError: boolean } {
  const seen = new Set<unknown>();
  let current = value;
  let code: string | undefined;
  let isDatabaseError = false;

  while (isRecord(current) && !seen.has(current)) {
    seen.add(current);
    const candidateCode = safeDiagnosticCode(readProperty(current, 'code'));
    if (!code && candidateCode) code = candidateCode;
    if (
      (candidateCode && (SQL_STATE_CODE.test(candidateCode) || POSTGREST_CODE.test(candidateCode))) ||
      hasDatabaseErrorFields(current)
    ) {
      isDatabaseError = true;
    }
    current = readProperty(current, 'cause');
  }

  return { code, isDatabaseError };
}

/** Mask the values in a balanced parenthesised group, including nested groups. */
function maskParenthesised(text: string, open: number): string {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) {
        if (index === open + 2 && text[open + 1] === '…') return text;
        return `${text.slice(0, open)}(…)${text.slice(index + 1)}`;
      }
    }
  }
  return `${text.slice(0, open)}(…)`;
}

function maskPostgresRowValues(text: string): string {
  let safe = text;

  for (let guard = 0; guard < 10; guard += 1) {
    const match = /Failing row contains\s*\(/i.exec(safe);
    if (!match) break;
    const masked = maskParenthesised(safe, match.index + match[0].length - 1);
    if (masked === safe) break;
    safe = masked;
  }

  for (let guard = 0; guard < 10; guard += 1) {
    const match = /Key\s*\([^)]*\)\s*=\s*\(/i.exec(safe);
    if (!match) break;
    const masked = maskParenthesised(safe, match.index + match[0].length - 1);
    if (masked === safe) break;
    safe = masked;
  }

  return safe;
}

function redactSqlStatement(text: string): string {
  const marker = SQL_MARKER.exec(text);
  if (marker) {
    const sqlStart = marker.index + marker[0].length;
    const afterMarker = text.slice(sqlStart).trimStart().replace(/^["'`]+/, '');
    if (SQL_STATEMENT.test(afterMarker)) {
      return `${text.slice(0, sqlStart)}${REDACTED_SQL}`;
    }
  }

  const statement = SQL_STATEMENT.exec(text);
  if (!statement) return text;
  const prefix = text.slice(0, statement.index).trimEnd();
  return prefix ? `${prefix} ${REDACTED_SQL}` : REDACTED_SQL;
}

/** Remove row values, SQL text and common direct identifiers from free-form log text. */
export function sanitizeLogText(text: string): string {
  return redactSqlStatement(maskPostgresRowValues(text))
    .replace(EMAIL, '[email redacted]')
    .replace(SOCIAL_SECURITY_NUMBER, '[identifier redacted]')
    .replace(CREDIT_CARD_NUMBER, '[payment identifier redacted]')
    .replace(PHONE, '[phone redacted]')
    .replace(JWT, '[token redacted]')
    .replace(BEARER_TOKEN, 'Bearer [token redacted]');
}

function sanitizeUrl(value: string): string {
  try {
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
      const url = new URL(value);
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return sanitizeLogText(url.toString());
    }
  } catch {
    // Fall through to the conservative relative/invalid URL handling below.
  }
  return sanitizeLogText(value.split(/[?#]/, 1)[0]);
}

function isErrorLike(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return value instanceof Error || (
    typeof readProperty(value, 'message') === 'string' &&
    ['code', 'details', 'hint', 'cause'].some((key) => readProperty(value, key) !== undefined)
  );
}

/** Make a new error containing only a safe message, stack and diagnostic code. */
export function sanitizeLogError(error: unknown): Error {
  const summary = inspectError(error);
  const originalMessage = readProperty(error, 'message');
  const message = summary.isDatabaseError
    ? `Database request failed${summary.code ? ` (${summary.code})` : ''}`
    : typeof originalMessage === 'string'
      ? sanitizeLogText(originalMessage)
      : 'Error details redacted';
  const originalName = readProperty(error, 'name');
  const name = typeof originalName === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(originalName)
    ? originalName
    : 'Error';
  const safeError = new Error(message);
  safeError.name = name;

  if (summary.code) {
    Object.defineProperty(safeError, 'code', {
      value: summary.code,
      enumerable: true,
      configurable: true,
    });
  }

  const originalStack = readProperty(error, 'stack');
  if (typeof originalStack === 'string') {
    const frames = originalStack.split('\n').slice(1).map(sanitizeLogText).filter(Boolean);
    safeError.stack = `${name}: ${message}${frames.length > 0 ? `\n${frames.join('\n')}` : ''}`;
  }

  return safeError;
}

/** Project a log context onto safe scalar diagnostics; arbitrary row objects are never emitted. */
export function sanitizeLogValue(key: string, value: unknown): unknown {
  const normalizedKey = normalizeKey(key);
  if (isSensitiveKey(key)) return REDACTED;
  if (RAW_PAYLOAD_KEYS.has(normalizedKey)) return REDACTED_SQL;
  if (isCodeKey(key)) return safeDiagnosticCode(value) ?? REDACTED;
  if (value === null || value === undefined) return value;
  if (value instanceof Error || isErrorLike(value)) return sanitizeLogError(value);
  if (typeof value === 'string') {
    return normalizedKey === 'url' || normalizedKey === 'href' ? sanitizeUrl(value) : sanitizeLogText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? '' : 's'} redacted]`;
  if (isRecord(value)) return REDACTED_STRUCTURED_DATA;
  return REDACTED;
}

/** Apply field-aware redaction to a flat object such as logger context or breadcrumb data. */
export function sanitizeLogContext(context: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    safe[key] = sanitizeLogValue(key, value);
  }
  return safe;
}

function sanitizeSentryUrl(url: string): string {
  return sanitizeUrl(url);
}

/** Defence-in-depth Sentry scrubber for exceptions, request data and breadcrumbs. */
export function sanitizeSentryEvent<T extends Event>(event: T, originalException?: unknown): T {
  const diagnosticCode = getDiagnosticCode(originalException) ?? getDiagnosticCode(event.tags) ?? getDiagnosticCode(event.extra);
  if (diagnosticCode) event.tags = { ...event.tags, error_code: diagnosticCode };

  if (event.request) {
    if (event.request.url) event.request.url = sanitizeSentryUrl(event.request.url);
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    delete event.request.headers;
    delete event.request.env;
  }

  if (event.extra) event.extra = {};
  if (typeof event.message === 'string') event.message = sanitizeLogText(event.message);
  if (event.logentry) {
    if (typeof event.logentry.message === 'string') event.logentry.message = sanitizeLogText(event.logentry.message);
    if (event.logentry.params) event.logentry.params = [];
  }

  if (event.exception?.values) {
    for (const exception of event.exception.values) {
      if (typeof exception.value === 'string') exception.value = sanitizeLogText(exception.value);
      if (typeof exception.type === 'string') exception.type = sanitizeLogText(exception.type);
      if (typeof exception.module === 'string') exception.module = sanitizeLogText(exception.module);
      for (const frame of exception.stacktrace?.frames ?? []) {
        delete frame.vars;
        if (typeof frame.filename === 'string') frame.filename = sanitizeLogText(frame.filename);
        if (typeof frame.abs_path === 'string') frame.abs_path = sanitizeLogText(frame.abs_path);
      }
    }
  }

  if (event.breadcrumbs) {
    for (const breadcrumb of event.breadcrumbs) {
      if (typeof breadcrumb.message === 'string') breadcrumb.message = sanitizeLogText(breadcrumb.message);
      if (typeof breadcrumb.category === 'string') breadcrumb.category = sanitizeLogText(breadcrumb.category);
      if (breadcrumb.data) breadcrumb.data = sanitizeLogContext(breadcrumb.data);
    }
  }

  if (event.tags) {
    for (const [key, value] of Object.entries(event.tags)) {
      const safe = sanitizeLogValue(key, value);
      event.tags[key] = typeof safe === 'string' || typeof safe === 'number' || typeof safe === 'boolean'
        ? safe
        : REDACTED;
    }
  }

  if (event.user) {
    const userId = event.user.id;
    event.user = userId === undefined
      ? {}
      : { id: typeof userId === 'string' ? sanitizeLogText(userId) : userId };
  }

  return event;
}
