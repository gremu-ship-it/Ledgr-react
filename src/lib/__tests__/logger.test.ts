import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Sentry from '@sentry/react';
import { createLogger, logger } from '../logger';
import { sanitizeLogText, sanitizeSentryEvent } from '../logSanitizer';

vi.mock('@sentry/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/react')>()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

describe('logger', () => {
  let consoleSpy: {
    debug: ReturnType<typeof vi.spyOn>;
    info: ReturnType<typeof vi.spyOn>;
    warn: ReturnType<typeof vi.spyOn>;
    error: ReturnType<typeof vi.spyOn>;
  };

  beforeEach(() => {
    consoleSpy = {
      debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
      info: vi.spyOn(console, 'info').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('should create a module-scoped logger', () => {
    const log = createLogger('TestModule');
    expect(log).toBeDefined();
    expect(log.debug).toBeTypeOf('function');
    expect(log.info).toBeTypeOf('function');
    expect(log.warn).toBeTypeOf('function');
    expect(log.error).toBeTypeOf('function');
    expect(log.fatal).toBeTypeOf('function');
    expect(log.child).toBeTypeOf('function');
  });

  it('should export a root logger', () => {
    expect(logger).toBeDefined();
    expect(logger.info).toBeTypeOf('function');
  });

  it('should log info messages to console.info', () => {
    const log = createLogger('TestModule');
    log.info('test message');
    expect(consoleSpy.info).toHaveBeenCalled();
  });

  it('should log warn messages to console.warn', () => {
    const log = createLogger('TestModule');
    log.warn('test warning');
    expect(consoleSpy.warn).toHaveBeenCalled();
  });

  it('should log error messages to console.error', () => {
    const log = createLogger('TestModule');
    log.error('test error');
    expect(consoleSpy.error).toHaveBeenCalled();
  });

  it('should log errors with Error objects', () => {
    const log = createLogger('TestModule');
    const err = new Error('something broke');
    log.error('operation failed', err);
    expect(consoleSpy.error).toHaveBeenCalled();
  });

  it('should create child loggers with merged context', () => {
    const log = createLogger('TestModule');
    const child = log.child({ businessId: 'biz-123' });
    expect(child).toBeDefined();
    child.info('child message');
    expect(consoleSpy.info).toHaveBeenCalled();
  });

  it('should include module name in the output', () => {
    const log = createLogger('TestModule');
    log.info('hello');
    // The first argument should contain the module name
    const call = consoleSpy.info.mock.calls[0];
    expect(call.some((arg: unknown) => typeof arg === 'string' && arg.includes('TestModule'))).toBe(true);
  });

  it('keeps numeric migration diagnostics while redacting formatted payment identifiers', () => {
    expect(sanitizeLogText('Migration 20261025000003 is not applied')).toBe('Migration 20261025000003 is not applied');
    expect(sanitizeLogText('Payment number 0000 0000 0000 0000 declined')).toBe('Payment number [payment identifier redacted] declined');
  });

  it('sanitizes raw database errors and sensitive context before console and Sentry', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.invalid/1');
    const captureException = vi.mocked(Sentry.captureException);
    captureException.mockReturnValue('test-event-id');
    const databaseError = Object.assign(
      new Error('duplicate key value for fixture@example.invalid'),
      {
        code: '23505',
        details: 'Key (email)=(fixture@example.invalid) already exists; Failing row contains (sensitive-row-value).',
        hint: 'Patient Example Person has phone +265 000 000 000',
        query: 'INSERT INTO patient_records (email) VALUES (fixture@example.invalid)',
      },
    );

    createLogger('TestModule').child({ operation: 'save' }).error(
      'Database save failed for fixture@example.invalid',
      databaseError,
      {
        businessId: 'biz-123',
        userId: 'user-123',
        patientName: 'Example Person',
        email: 'fixture@example.invalid',
        phone: '+265 000 000 000',
        query: 'SELECT * FROM patient_records WHERE email = fixture@example.invalid',
        attempt: 2,
      },
    );

    const consoleOutput = consoleSpy.error.mock.calls.flatMap((call: unknown[]) => call).map((argument: unknown) => {
      if (argument instanceof Error) return `${argument.name}: ${argument.message}; code=${(argument as Error & { code?: string }).code}`;
      if (typeof argument === 'string') return argument;
      return JSON.stringify(argument);
    }).join(' ');
    expect(consoleOutput).toContain('23505');
    expect(consoleOutput).toContain('TestModule');
    expect(consoleOutput).not.toContain('fixture@example.invalid');
    expect(consoleOutput).not.toContain('sensitive-row-value');
    expect(consoleOutput).not.toContain('Example Person');
    expect(consoleOutput).not.toContain('INSERT INTO');
    expect(consoleOutput).not.toContain('+265 000 000 000');

    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Database request failed (23505)',
        code: '23505',
      }),
      expect.objectContaining({
        tags: expect.objectContaining({ module: 'TestModule', operation: 'save', error_code: '23505' }),
        extra: expect.objectContaining({
          businessId: 'biz-123',
          userId: 'user-123',
          attempt: 2,
          patientName: '[redacted]',
          email: '[redacted]',
          phone: '[redacted]',
          query: '[SQL details redacted]',
        }),
      }),
    );
    const sentryOptions = captureException.mock.calls[0]?.[1] as { extra?: Record<string, unknown> } | undefined;
    expect(JSON.stringify(sentryOptions?.extra)).not.toContain('fixture@example.invalid');
    expect(JSON.stringify(sentryOptions?.extra)).not.toContain('sensitive-row-value');
  });

  it('sanitizes PostgREST errors nested in structured logger context', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@example.invalid/1');
    const captureMessage = vi.mocked(Sentry.captureMessage);
    captureMessage.mockReturnValue('test-message-id');
    const rawPostgrestError = {
      code: '23502',
      message: 'null value in patient_records row',
      details: 'Failing row contains (fixture@example.invalid, sensitive-row-value).',
    };

    createLogger('Repository').error('Insert failed', {
      operation: 'insert',
      error: rawPostgrestError,
    });

    const consoleOutput = consoleSpy.error.mock.calls.flatMap((call: unknown[]) => call).map((argument: unknown) => {
      if (argument instanceof Error) return `${argument.name}: ${argument.message}; code=${(argument as Error & { code?: string }).code}`;
      if (typeof argument === 'string') return argument;
      return JSON.stringify(argument);
    }).join(' ');
    expect(consoleOutput).toContain('23502');
    expect(consoleOutput).not.toContain('fixture@example.invalid');
    expect(consoleOutput).not.toContain('sensitive-row-value');
    const consoleMeta = consoleSpy.error.mock.calls[0]?.[1] as { error?: Error & { code?: string } } | undefined;
    expect(consoleMeta?.error?.message).toBe('Database request failed (23502)');
    expect(consoleMeta?.error?.code).toBe('23502');

    expect(captureMessage).toHaveBeenCalledWith(
      'Insert failed',
      expect.objectContaining({
        tags: expect.objectContaining({ module: 'Repository', operation: 'insert', error_code: '23502' }),
      }),
    );
  });

  it('scrubs direct Sentry events, including exception values and request payloads', () => {
    const event = {
      message: 'Query failed: SELECT id FROM patient_records WHERE email = fixture@example.invalid',
      logentry: { message: 'Contact fixture@example.invalid', params: ['sensitive-row-value'] },
      request: {
        url: 'https://app.example.invalid/records?email=fixture@example.invalid',
        method: 'POST',
        cookies: { session: 'secret-cookie' },
        data: { patientName: 'Example Person' },
        query_string: 'email=fixture@example.invalid',
        headers: { authorization: 'Bearer private-token' },
        env: { PRIVATE_KEY: 'secret' },
      },
      exception: {
        values: [{
          type: 'PostgrestError',
          value: 'Failed insert. Failing row contains (fixture@example.invalid, sensitive-row-value).',
          stacktrace: { frames: [{ vars: { patientName: 'Example Person' } }] },
        }],
      },
      breadcrumbs: [{
        message: 'Loaded fixture@example.invalid',
        data: { code: '23505', patientName: 'Example Person', query: 'SELECT * FROM patient_records' },
      }],
      tags: { email: 'fixture@example.invalid' },
      extra: { email: 'fixture@example.invalid' },
      user: { id: 'user-123', email: 'fixture@example.invalid', ip_address: '192.0.2.10' },
    } as Parameters<typeof sanitizeSentryEvent>[0];

    const directException = Object.assign(new Error('Database error fixture@example.invalid'), { code: '23505' });
    const safeEvent = sanitizeSentryEvent(event, directException);
    expect(safeEvent.message).toBe('Query failed: [SQL details redacted]');
    expect(safeEvent.logentry?.message).toBe('Contact [email redacted]');
    expect(safeEvent.logentry?.params).toEqual([]);
    expect(safeEvent.request?.url).toBe('https://app.example.invalid/records');
    expect(safeEvent.request?.cookies).toBeUndefined();
    expect(safeEvent.request?.data).toBeUndefined();
    expect(safeEvent.request?.query_string).toBeUndefined();
    expect(safeEvent.request?.headers).toBeUndefined();
    expect(safeEvent.request?.env).toBeUndefined();
    expect(safeEvent.exception?.values?.[0]?.value).toBe('Failed insert. Failing row contains (…).');
    expect(safeEvent.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
    expect(safeEvent.breadcrumbs?.[0]?.data).toMatchObject({
      code: '23505',
      patientName: '[redacted]',
      query: '[SQL details redacted]',
    });
    expect(safeEvent.tags).toMatchObject({ error_code: '23505', email: '[redacted]' });
    expect(safeEvent.extra).toEqual({});
    expect(safeEvent.user).toEqual({ id: 'user-123' });
    expect(JSON.stringify(safeEvent)).not.toContain('fixture@example.invalid');
    expect(JSON.stringify(safeEvent)).not.toContain('sensitive-row-value');
    expect(JSON.stringify(safeEvent)).not.toContain('Example Person');
    expect(JSON.stringify(safeEvent)).not.toContain('private-token');
  });
});
