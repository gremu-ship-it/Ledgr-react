/**
 * The TTL the client sends when it asks for an approval token.
 *
 * 20270226000000 caps a token at 30 minutes and refuses anything above it with
 * 22023. That makes the client's choice load-bearing: a call site that sent
 * more than 30 -- or let a user pick the lifetime -- would fail at request time
 * with an error the till has no way to recover from mid-sale.
 *
 * There are exactly two minting call sites. Both must send 15, hard-coded:
 *
 *   request_pos_approval        src/services/posCorrectionRpc.ts    (voids, refunds)
 *   request_pos_price_override  src/services/posPriceOverrideRpc.ts (price caps, discounts)
 *
 * The assertion is deliberately on the ARGUMENT THE RPC RECEIVES, not on a
 * constant being defined: a constant that is imported and then not passed would
 * pass a weaker test.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const rpc = vi.fn();

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

import { requestPosApproval } from '@/services/posCorrectionRpc';
import { requestPosPriceOverride } from '@/services/posPriceOverrideRpc';

const BUSINESS = '11111111-1111-1111-1111-111111111111';
const DOCUMENT = '22222222-2222-2222-2222-222222222222';
const PRODUCT  = '33333333-3333-3333-3333-333333333333';

beforeEach(() => {
  rpc.mockReset();
});

describe('every approval-token request sends a TTL the server will accept', () => {
  it('request_pos_approval is asked for 15 minutes, and the request succeeds', async () => {
    rpc.mockResolvedValue({
      data: { token: 'tok-1', expires_at: '2026-12-14T10:15:00Z' },
      error: null,
    });

    const result = await requestPosApproval(BUSINESS, 'void_sale', DOCUMENT, 'wrong item');

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe('request_pos_approval');
    expect(args.p_ttl_minutes).toBe(15);
    // The cap is 30 and the default 15: 15 is inside the accepted range, so the
    // request above must resolve rather than throw.
    expect(result.token).toBe('tok-1');
  });

  it('request_pos_price_override is asked for 15 minutes, and the request succeeds', async () => {
    rpc.mockResolvedValue({
      data: { id: 'ov-1', token: 'tok-2', kind: 'price', expires_at: '2026-12-14T10:15:00Z' },
      error: null,
    });

    const result = await requestPosPriceOverride(BUSINESS, {
      kind: 'price', productId: PRODUCT, unitPrice: 800, reason: 'damaged box',
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe('request_pos_price_override');
    expect(args.p_ttl_minutes).toBe(15);
    expect(result.token).toBe('tok-2');
  });

  it('neither call site sends a TTL above the 30-minute ceiling', async () => {
    rpc.mockResolvedValue({ data: { token: 't', expires_at: '' }, error: null });
    await requestPosApproval(BUSINESS, 'void_sale', DOCUMENT);
    const [, approvalArgs] = rpc.mock.calls[0];
    expect(Number(approvalArgs.p_ttl_minutes)).toBeLessThanOrEqual(30);

    rpc.mockReset();
    rpc.mockResolvedValue({ data: { id: 'o', token: 't', kind: 'discount', expires_at: '' }, error: null });
    await requestPosPriceOverride(BUSINESS, { kind: 'discount', maxDiscountPercent: 20 });
    const [, overrideArgs] = rpc.mock.calls[0];
    expect(Number(overrideArgs.p_ttl_minutes)).toBeLessThanOrEqual(30);
  });

  it('the TTL is not taken from the caller: a user cannot choose the lifetime', async () => {
    rpc.mockResolvedValue({ data: { id: 'o', token: 't', kind: 'discount', expires_at: '' }, error: null });

    // The function signatures take business/action/document/reason and the
    // override request respectively -- never a ttl. Passing one through the
    // request object must not reach the RPC.
    await requestPosPriceOverride(BUSINESS, {
      kind: 'discount',
      maxDiscountPercent: 20,
      // @ts-expect-error deliberately outside the contract
      ttlMinutes: 600,
    });
    const [, args] = rpc.mock.calls[0];
    expect(args.p_ttl_minutes).toBe(15);
    expect(args.p_ttl_minutes).not.toBe(600);
  });
});
