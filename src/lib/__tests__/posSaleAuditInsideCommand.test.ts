/**
 * 20270227000000 moves the `pos_sale` audit entry INTO post_pos_sale.
 *
 * Two claims are made by that migration, and both are the kind that decay:
 *
 *   1. The sale's body is carried forward verbatim from production. The only
 *      change is an added block; no existing line is edited, removed or
 *      reordered. If that stops being true, the migration is doing far more
 *      than its header says and a reviewer can no longer check it by reading
 *      the header.
 *
 *   2. The audit call sits AFTER the idempotent-replay return. There is no
 *      unique constraint on audit_log that would refuse a second entry for the
 *      same sale, so position is the entire guarantee that replaying a
 *      clientKey does not append a duplicate.
 *
 * Both are asserted against the migration file, because production's behaviour
 * is what the file installs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');

const NEW_FILE = '20270227000000_pos_sale_audit_inside_the_command.sql';
const APPLIED_FILE = '20270223000000_pos_reserves_its_own_document_number.sql';

/** The body between a function's dollar-quote delimiters, as pg_proc stores it. */
function bodyOf(file: string, fn: string): string[] {
  const text = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/\r/g, '');
  const start = text.indexOf(`create or replace function public.${fn}(`);
  expect(start, `${fn} not found in ${file}`).toBeGreaterThan(-1);
  const lines = text.slice(start).split('\n');
  const open = lines.findIndex((l) => l.trim().startsWith('as $'));
  expect(open, `${fn} has no dollar-quoted body`).toBeGreaterThan(-1);
  const close = lines.findIndex((l, i) => i > open && ['$$;', '$fn$;'].includes(l.trim()));
  expect(close, `${fn} body is not closed`).toBeGreaterThan(open);
  return lines.slice(open + 1, close);
}

const before = bodyOf(APPLIED_FILE, 'post_pos_sale');
const after = bodyOf(NEW_FILE, 'post_pos_sale');

describe('post_pos_sale carries production forward and only adds the audit call', () => {
  it('changes nothing: the new body is the applied body with lines inserted', () => {
    // Walk the applied body and the new body together. Every applied line must
    // appear, in order, unchanged. Nothing may be deleted or edited.
    let j = 0;
    const removed: string[] = [];
    for (const line of before) {
      while (j < after.length && after[j] !== line) j += 1;
      if (j === after.length) removed.push(line);
      else j += 1;
    }
    expect(removed, 'these applied lines were edited or removed').toEqual([]);
    expect(after.length).toBeGreaterThan(before.length);
  });

  it('inserts exactly one contiguous block, and nothing is reordered', () => {
    // Find the first index where the two diverge; from there the remainder must
    // match once the inserted block is skipped. That pins the change to one
    // location instead of scattering it through the body.
    const at = after.findIndex((line, i) => line !== before[i]);
    expect(at).toBeGreaterThan(-1);

    const added = after.length - before.length;
    expect(after.slice(at, at + added).join('\n')).toContain('_ledgr_pos_audit_entry');
    expect(after.slice(0, at)).toEqual(before.slice(0, at));
    expect(after.slice(at + added)).toEqual(before.slice(at));
  });

  it('the only inserted block is the audit call', () => {
    const at = after.findIndex((line, i) => line !== before[i]);
    const added = after.length - before.length;
    const block = after.slice(at, at + added);
    // The block declares no variables and calls no other function: if it did,
    // "one perform" would be a false description of the change.
    expect(block.filter((l) => l.includes('perform'))).toHaveLength(1);
    expect(block.join('\n')).toContain("'pos_sale'");
    expect(block.join('\n')).not.toContain('log_manual_audit_event');
  });

  it('the audit call comes after the idempotent-replay return', () => {
    const text = after.join('\n');
    const replay = text.indexOf("'idempotent', true");
    const audit = text.indexOf('_ledgr_pos_audit_entry');
    expect(replay, 'the replay return is missing from the body').toBeGreaterThan(-1);
    expect(audit, 'the audit call is missing from the body').toBeGreaterThan(-1);
    // Replaying a clientKey returns the existing invoice here; an entry written
    // before this point would be appended again on every retry.
    expect(audit).toBeGreaterThan(replay);
  });

  it('the sale never calls the client audit entry point', () => {
    expect(after.join('\n')).not.toContain('log_manual_audit_event');
  });

  it('the entry is built from what the sale wrote, not from the payload', () => {
    const text = after.join('\n');
    // The invoice id and number are the command's own outputs. A sale that took
    // these from the payload could name an invoice it did not create.
    expect(text).toContain("'invoiceId', v_invoice_id");
    expect(text).toContain("'invoiceNumber', v_number");
    expect(text).not.toContain("p_payload->>'id'");
    expect(text).not.toContain("p_payload->>'number'");
  });
});

describe('_ledgr_pos_audit_entry chains through the shared tail', () => {
  const text = readFileSync(join(MIGRATIONS, NEW_FILE), 'utf8').replace(/\r/g, '');

  it('is definer-owned, pinned, and revoked from every client role', () => {
    const def = text.slice(text.indexOf('create or replace function public._ledgr_pos_audit_entry('));
    const header = def.slice(0, def.indexOf('as $fn$'));
    expect(header).toContain('security definer');
    expect(header).toContain('set search_path = public');
    expect(text).toMatch(/revoke all on function public\._ledgr_pos_audit_entry\(uuid, text, uuid, text, jsonb, text\)\s*\n\s*from public, anon, authenticated;/);
  });

  it('delegates the chain-and-insert tail to the one shared helper', () => {
    const body = bodyOf(NEW_FILE, '_ledgr_pos_audit_entry').join('\n');
    const lm = bodyOf(NEW_FILE, 'log_manual_audit_event').join('\n');
    // The hash, audit_chain_hash and INSERT live once, in _ledgr_audit_append.
    expect(body).toContain('_ledgr_audit_append');
    expect(body).not.toContain('insert into public.audit_log');
    expect(lm).toContain('_ledgr_audit_append');
    expect(lm).not.toContain('audit_chain_hash');
  });

  it('refuses an event type outside the till set, and a foreign invoice', () => {
    const body = bodyOf(NEW_FILE, '_ledgr_pos_audit_entry').join('\n');
    expect(body).toContain("'pos_sale', 'pos_refund', 'pos_void'");
    expect(body).toContain('22023');
    expect(body).toContain('where id = p_resource_id and business_id = p_business_id');
  });
});
