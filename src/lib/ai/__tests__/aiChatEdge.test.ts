import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped ESM release test helper
import { loadEdge, mockClient } from '../../../../tests/release/edge-loader.mjs';

const biz1 = '00000000-0000-0000-0000-000000000101';
const biz2 = '00000000-0000-0000-0000-000000000202';

describe('ai-chat Edge Function provider & context handling', () => {
  it('auto-selects Anthropic when ANTHROPIC_API_KEY is set without AI_PROVIDER/AI_API_KEY and honours businessId', async () => {
    let calledUrl = '';
    let calledHeaders: Record<string, string> = {};
    let calledModel = '';
    const rpcBusinessIds: string[] = [];

    const client = mockClient({
      user: { id: 'user-1' },
      resolveQuery: (call: { table: string }) => {
        if (call.table === 'business_users') {
          return {
            data: [
              { business_id: biz1, role: 'owner', businesses: { id: biz1, name: 'First Co', deleted_at: null } },
              { business_id: biz2, role: 'owner', businesses: { id: biz2, name: 'Eagle Nova Horizon Holdings Ltd. Co.', deleted_at: null } },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      },
      resolveRpc: (name: string, args: unknown) => {
        if (name === 'ai_context') {
          const pBusinessId = (args as { p_business_id: string }).p_business_id;
          rpcBusinessIds.push(pBusinessId);
          return {
            data: {
              company: { id: pBusinessId, name: 'Eagle Nova Horizon Holdings Ltd. Co.', currency: 'MWK' },
              kpis: { period_start: '2026-12-01', period_end: '2026-12-31', revenue_mtd: 20_000_000, expenses_mtd: 12_000_000, net_profit_mtd: 8_000_000, profit_margin_pct: 40, cash_balance: 15_000_000, receivables_total: 4_000_000, overdue_total: 1_000_000, open_invoice_count: 2, payables_total: 500_000, avg_days_to_pay: 28, expense_ratio_pct: 60 },
              monthlyTrend: [],
              overdueInvoices: [],
              topExpenses: [],
              topCustomers: [],
              upcomingReceivables: [],
              upcomingPayables: [],
              anomalies: [],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });

    const edge = loadEdge('ai-chat', {
      client,
      env: {
        AI_API_KEY: undefined,
        AI_PROVIDER: undefined,
        ANTHROPIC_API_KEY: 'sk-ant-synthetic',
      },
      provider: async (url: string, init: RequestInit) => {
        calledUrl = url;
        calledHeaders = (init.headers ?? {}) as Record<string, string>;
        const parsed = JSON.parse(String(init.body ?? '{}')) as { model?: string; system?: string };
        calledModel = parsed.model ?? '';
        expect(parsed.system).toContain('Eagle Nova Horizon Holdings Ltd. Co.');
        return new Response(
          JSON.stringify({ content: [{ type: 'text', text: 'Structured financial analysis for Eagle Nova.' }] }),
          { status: 200 },
        );
      },
    }) as { invoke: (req: Request) => Promise<Response> };

    const res = await edge.invoke(new Request('https://r13.invalid/ai-chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'can you conduct financial analysis of my business' }],
        context: {
          businessId: biz2,
          businessName: 'Eagle Nova Horizon Holdings Ltd. Co.',
          currentRoute: '/insights',
          operatingModels: ['CONSTRUCTION'],
        },
      }),
    }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.provider).toBe('anthropic');
    expect(body.content).toBe('Structured financial analysis for Eagle Nova.');
    expect(body.actionUrl).toBe('/reports/trial-balance');
    expect(body.suggestions.length).toBeGreaterThan(0);
    expect(rpcBusinessIds).toEqual([biz2]);
    expect(calledUrl).toBe('https://api.anthropic.com/v1/messages');
    expect(calledHeaders['x-api-key']).toBe('sk-ant-synthetic');
    expect(calledModel).toBe('claude-sonnet-4-20250514');
  });
});
