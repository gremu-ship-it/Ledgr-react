import { beforeEach, describe, expect, it, vi } from 'vitest';

const aiApi = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('@/lib/supabase', () => ({
  supabase: { functions: { invoke: aiApi.invoke } },
}));

import '@/i18n';
import {
  getContextualPromptChips,
  getIntelligentFallbackResponse,
  sendAiChatMessage,
  type BusinessContextSnapshot,
  type ChatMessage,
} from '../aiChatService';

const context: BusinessContextSnapshot = {
  businessId: 'business-1',
  businessName: 'Ledger Ltd',
  currency: 'MWK',
  operatingModels: ['MANUFACTURING'],
  plan: 'enterprise',
  currentRoute: '/manufacturing/costing',
};

const userMessage = (content: string): ChatMessage => ({
  id: 'user-1',
  role: 'user',
  content,
  timestamp: new Date().toISOString(),
});

beforeEach(() => {
  aiApi.invoke.mockReset();
});

describe('getContextualPromptChips', () => {
  it('serves costing prompts on manufacturing routes', () => {
    expect(getContextualPromptChips('/manufacturing/costing')).toEqual([
      'How to calculate direct labor and BOM overhead?',
      'Explain difference between markup % and gross margin %',
      'How do scrap factors affect unit production cost?',
    ]);
  });

  it('serves retention/RFI prompts on construction routes', () => {
    expect(getContextualPromptChips('/construction/payment-certificates')).toEqual([
      'How does retention aging work on payment certificates?',
      'What is the difference between RFI and Change Order?',
      'How to match delivery notes to supplier bills?',
    ]);
  });

  it('serves receipt/scanner/CSV prompts on POS and product routes', () => {
    expect(getContextualPromptChips('/pos')).toEqual([
      'How do I set up 80mm thermal receipt printing?',
      'How to scan barcodes using a mobile phone camera?',
      'How to bulk import products via CSV?',
    ]);
    expect(getContextualPromptChips('/products')).toHaveLength(3);
  });

  it('serves accounting prompts on report, account and invoice routes', () => {
    for (const route of ['/reports', '/accounts', '/invoices']) {
      expect(getContextualPromptChips(route)).toEqual([
        'What is the formula for Working Capital ratio?',
        'Explain VAT output tax vs VAT input tax recovery',
        'How are unbalanced journal entries prevented in Ledgr?',
      ]);
    }
  });

  it('serves payroll prompts, insights analysis prompts, and a general set elsewhere', () => {
    expect(getContextualPromptChips('/payroll/pay-runs')[0]).toBe('How is PAYE tax calculated on salaries?');
    expect(getContextualPromptChips('/insights')).toEqual([
      'Conduct a financial analysis of my business',
      'Which invoices are overdue?',
      'Forecast my cash flow for 3 months',
      'What should I improve right now?',
    ]);
    expect(getContextualPromptChips('/dashboard')).toEqual([
      'How do I issue shares and record equity capital?',
      'What are the 11 Construction workflow stages in Ledgr?',
      'How does local-first offline desktop sync work?',
      'Help me understand my profit and loss report',
    ]);
  });
});

describe('getIntelligentFallbackResponse', () => {
  it('answers costing and pricing questions with both formulas and a deep link', () => {
    const answer = getIntelligentFallbackResponse('Explain markup vs gross margin', context);
    expect(answer.content).toContain('Manufacturing Costing & Pricing Formulas');
    expect(answer.content).toContain('\\frac{\\text{Total Unit Cost}}{1 - \\text{Target Margin \\%}}');
    expect(answer.content).toContain('\\times (1 + \\text{Markup \\%})');
    expect(answer.actionUrl).toBe('/manufacturing/costing');
    expect(answer.actionLabel).toBe('Open Costing & Pricing Engine');
  });

  it('answers construction retention questions with the 11 workflow stages', () => {
    const answer = getIntelligentFallbackResponse('How does retention aging work?', context);
    expect(answer.content).toContain('Ledgr provides all 11 workflow items in sequence');
    expect(answer.actionUrl).toBe('/construction/payment-certificates');
    expect(answer.actionLabel).toBe('View Payment Certificates');
  });

  it('answers POS printing and barcode questions', () => {
    const answer = getIntelligentFallbackResponse('set up an 80mm thermal receipt printer', context);
    expect(answer.content).toContain('80mm');
    expect(answer.content).toContain('EAN-13');
    expect(answer.actionUrl).toBe('/pos');
    expect(answer.actionLabel).toBe('Open POS Terminal');
  });

  it('answers offline desktop questions', () => {
    const answer = getIntelligentFallbackResponse('How does offline desktop sync work?', context);
    expect(answer.content).toContain('14-day offline lease token');
    expect(answer.actionUrl).toBe('/dashboard');
  });

  it('gives a business-aware general accounting answer by default', () => {
    const answer = getIntelligentFallbackResponse('Help me understand my profit and loss', context);
    expect(answer.content).toContain('Ledger Ltd');
    expect(answer.content).toContain('Financial Analysis');
    expect(answer.actionUrl).toBe('/insights');
  });
});

describe('sendAiChatMessage', () => {
  it('uses the Edge Function response when it succeeds', async () => {
    aiApi.invoke.mockResolvedValue({
      data: { content: 'From the Edge Function', actionUrl: '/reports', actionLabel: 'View Reports' },
      error: null,
    });

    const messages = [userMessage('What is working capital?')];
    const reply = await sendAiChatMessage(messages, context);

    expect(aiApi.invoke).toHaveBeenCalledWith('ai-chat', { body: { messages, context } });
    expect(reply).toMatchObject({
      role: 'assistant',
      content: 'From the Edge Function',
      actionUrl: '/reports',
      actionLabel: 'View Reports',
    });
    expect(reply.id).toMatch(/^ai-\d+$/);
    expect(Number.isNaN(Date.parse(reply.timestamp))).toBe(false);
  });

  it('falls back locally when the Edge Function throws', async () => {
    aiApi.invoke.mockRejectedValue(new Error('offline'));
    const reply = await sendAiChatMessage([userMessage('how do scrap factors affect cost?')], context);
    expect(reply.content).toContain('Direct Materials');
    expect(reply.actionUrl).toBe('/manufacturing/costing');
    expect(reply.role).toBe('assistant');
  });

  it('falls back locally when the Edge Function returns an error', async () => {
    aiApi.invoke.mockResolvedValue({ data: null, error: new Error('not deployed') });
    const reply = await sendAiChatMessage([userMessage('show me construction workflows')], context);
    expect(reply.content).toContain('11 workflow items');
    expect(reply.actionUrl).toBe('/construction/payment-certificates');
  });

  it('handles an empty conversation without crashing', async () => {
    aiApi.invoke.mockResolvedValue({ data: null, error: null });
    const reply = await sendAiChatMessage([], context);
    expect(reply.role).toBe('assistant');
    expect(reply.content).toContain('Ledger Ltd');
  });

  it('uses live ledger context when the Edge Function fails instead of returning a generic menu', async () => {
    aiApi.invoke.mockResolvedValue({ data: null, error: new Error('not configured') });
    const liveContext = {
      companyName: 'Eagle Nova Horizon Holdings Ltd. Co.',
      data: {
        generated_at: '2026-12-01T00:00:00Z',
        company: { id: 'business-1', name: 'Eagle Nova Horizon Holdings Ltd. Co.', currency: 'MWK', vat_registered: true, financial_year_start: '01-01' },
        kpis: {
          period_start: '2026-12-01',
          period_end: '2026-12-31',
          revenue_mtd: 25_000_000,
          expenses_mtd: 18_000_000,
          net_profit_mtd: 7_000_000,
          profit_margin_pct: 28,
          cash_balance: 14_000_000,
          receivables_total: 6_000_000,
          overdue_total: 2_500_000,
          open_invoice_count: 4,
          payables_total: 1_800_000,
          avg_days_to_pay: 32,
          expense_ratio_pct: 72,
        },
        monthlyTrend: [],
        overdueInvoices: [
          { invoice_id: 'inv-1', invoice_number: 'INV-101', customer: 'Shire Builders', amount_outstanding: 2_500_000, issue_date: '2026-10-01', due_date: '2026-10-31', days_overdue: 31 },
        ],
        topExpenses: [{ category: 'Materials', account_code: '5100', amount: 12_000_000, document_count: 10, period_days: 90 }],
        topCustomers: [],
        concentration: null,
        anomalies: [],
        upcomingReceivables: [],
        upcomingPayables: [],
      },
      knowledgeBase: [],
    };

    const reply = await sendAiChatMessage(
      [userMessage('can you conduct financial analysis of my business')],
      { ...context, businessName: 'Eagle Nova Horizon Holdings Ltd. Co.' },
      { liveContext },
    );

    expect(reply.content).toContain('Financial Analysis — Eagle Nova Horizon Holdings Ltd. Co.');
    expect(reply.content).toContain('MK 25,000,000');
    expect(reply.content).toContain('Shire Builders');
    expect(reply.content).not.toContain('Feel free to ask a specific question or choose one of the suggestion chips below');
    expect(reply.actionUrl).toBe('/reports/trial-balance');
    expect(reply.suggestions?.length).toBeGreaterThan(0);
  });
});
