/**
 * Ledgr AI conversational chat service.
 *
 * The Edge Function (`ai-chat`) is the preferred answer source; when it is
 * unavailable or unconfigured, the service automatically delegates to Ledgr's
 * live-data local analysis engine (`buildAssistantContext` + `answerLocally`)
 * and specialised ERP formulas so users still receive real, data-grounded
 * answers rather than generic menus.
 */

import { i18n } from '@/i18n';
import { supabase } from '@/lib/supabase';
import { buildAssistantContext } from '@/lib/ai/context';
import { KNOWLEDGE_BASE } from '@/lib/ai/knowledge';
import { answerLocally, suggestionsFor } from '@/lib/ai/provider';
import type { DataContext } from '@/lib/ai/types';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  actionUrl?: string;
  actionLabel?: string;
  suggestions?: string[];
  provider?: string;
}

export interface BusinessContextSnapshot {
  businessId: string;
  businessName: string;
  currency: string;
  operatingModels: string[];
  plan: string;
  currentRoute: string;
}

export interface AiChatResponse {
  content: string;
  actionUrl?: string;
  actionLabel?: string;
  suggestions?: string[];
  provider?: string;
}

export interface SendAiChatOptions {
  userId?: string | null;
  branchId?: string | null;
  liveContext?: DataContext | null;
}

const tr = (key: string, options?: Record<string, unknown>) => String(i18n.t(key, options));

/** Contextual suggestion chips based on the active route. */
export function getContextualPromptChips(currentRoute: string): string[] {
  if (currentRoute.includes('/insights') || currentRoute.includes('/ai')) {
    return [
      tr('ai.chat.chips.insightsAnalysis'),
      tr('ai.chat.chips.insightsOverdue'),
      tr('ai.chat.chips.insightsForecast'),
      tr('ai.chat.chips.insightsImprove'),
    ];
  }
  if (currentRoute.includes('/manufacturing')) {
    return [
      tr('ai.chat.chips.manufacturingLabor'),
      tr('ai.chat.chips.manufacturingMarkup'),
      tr('ai.chat.chips.manufacturingScrap'),
    ];
  }
  if (currentRoute.includes('/construction')) {
    return [
      tr('ai.chat.chips.constructionRetention'),
      tr('ai.chat.chips.constructionRfi'),
      tr('ai.chat.chips.constructionDelivery'),
    ];
  }
  if (currentRoute.includes('/pos') || currentRoute.includes('/inventory') || currentRoute.includes('/products')) {
    return [
      tr('ai.chat.chips.posThermal'),
      tr('ai.chat.chips.posBarcode'),
      tr('ai.chat.chips.posCsv'),
    ];
  }
  if (
    currentRoute.includes('/reports')
    || currentRoute.includes('/accounts')
    || currentRoute.includes('/invoices')
  ) {
    return [
      tr('ai.chat.chips.reportsWorkingCapital'),
      tr('ai.chat.chips.reportsVat'),
      tr('ai.chat.chips.reportsJournals'),
    ];
  }
  if (currentRoute.includes('/payroll')) {
    return [
      tr('ai.chat.chips.payrollPaye'),
      tr('ai.chat.chips.payrollReversal'),
      tr('ai.chat.chips.payrollPayslips'),
    ];
  }

  return [
    tr('ai.chat.chips.generalEquity'),
    tr('ai.chat.chips.generalStages'),
    tr('ai.chat.chips.generalOffline'),
    tr('ai.chat.chips.generalPnl'),
  ];
}

function inferActionForPrompt(userPrompt: string): { actionUrl?: string; actionLabel?: string } {
  const q = userPrompt.toLowerCase();
  if (/\b(overdue|receivable|debtor|unpaid\s+invoice|invoice)\b/.test(q)) {
    return { actionUrl: '/invoices', actionLabel: tr('ai.chat.actions.invoices') };
  }
  if (/\b(expense|spend|payable|bill|supplier)\b/.test(q)) {
    return { actionUrl: '/expenses', actionLabel: tr('ai.chat.actions.expenses') };
  }
  if (/\b(tax|vat|paye|wht|mra|withholding|tpin)\b/.test(q)) {
    return { actionUrl: '/tax', actionLabel: tr('ai.chat.actions.tax') };
  }
  if (/\b(payroll|salary|payslip|pay\s+run)\b/.test(q)) {
    return { actionUrl: '/payroll', actionLabel: tr('ai.chat.actions.payroll') };
  }
  if (/\b(reconcil|bank|statement|airtel\s*money|mpamba)\b/.test(q)) {
    return { actionUrl: '/bank-reconciliation/accounts', actionLabel: tr('ai.chat.actions.bankReconciliation') };
  }
  if (/\b(journal|anomal|unusual|duplicate|outlier)\b/.test(q)) {
    return { actionUrl: '/journals', actionLabel: tr('ai.chat.actions.journals') };
  }
  if (/\b(financial\s+analys(is|e)|p\s*&\s*l|profit\s+and\s+loss|balance\s+sheet|working\s+capital|perform(ance|ing)?|overview|summary)\b/.test(q)) {
    return { actionUrl: '/reports/trial-balance', actionLabel: tr('ai.chat.actions.reports') };
  }
  return { actionUrl: '/insights', actionLabel: tr('ai.chat.actions.insights') };
}

function isLiveFinancialQuery(query: string): boolean {
  return /\b(financial\s+analys|analy[sz]e\s+(my|the|our)?\s*(business|company|finances|books)|my\s+(profit|margin|revenue|expenses?|cash|invoices?|customers?|business)|how\s+(is|are|'?s|was)\s+(my|the|our)?\s*(business|company|things)|how\s+(am\s+i|are\s+we)\s+doing|overdue|forecast|cash\s*flow|runway|anomal|what\s+should\s+i\s+improve|top\s+(expenses?|customers?)|upcoming\s+(bills?|payables?)|tax\s+due|mra\s+due)\b/i.test(query);
}

/**
 * Intelligent fallback engine for ERP guidance, accounting math, navigation,
 * and live-ledger financial analysis when `liveContext` is provided.
 * Exported so the rule table can be unit-tested directly.
 */
export function getIntelligentFallbackResponse(
  userPrompt: string,
  context: BusinessContextSnapshot,
  liveContext?: DataContext,
): AiChatResponse {
  const query = userPrompt.toLowerCase();

  // If we have live ledger data and the user is asking about their business
  // finances (analysis, profit margin, cash flow, overdue invoices, etc.),
  // answer from the live data engine first rather than generic ERP definitions.
  if (liveContext?.data?.kpis && isLiveFinancialQuery(userPrompt)) {
    const content = answerLocally(userPrompt, liveContext);
    const action = inferActionForPrompt(userPrompt);
    return {
      content,
      ...action,
      suggestions: suggestionsFor(userPrompt, liveContext),
      provider: 'ledgr-rules',
    };
  }

  if (
    query.includes('markup')
    || query.includes('margin')
    || query.includes('costing')
    || query.includes('cost')
    || query.includes('bom')
  ) {
    return {
      content: tr('ai.chat.fallback.cost'),
      actionUrl: '/manufacturing/costing',
      actionLabel: tr('ai.chat.actions.costing'),
    };
  }

  if (query.includes('construction') || query.includes('retention') || query.includes('payment certificate')) {
    return {
      content: tr('ai.chat.fallback.construction'),
      actionUrl: '/construction/payment-certificates',
      actionLabel: tr('ai.chat.actions.paymentCertificates'),
    };
  }

  if (query.includes('pos') || query.includes('barcode') || query.includes('thermal') || query.includes('receipt')) {
    return {
      content: tr('ai.chat.fallback.pos'),
      actionUrl: '/pos',
      actionLabel: tr('ai.chat.actions.pos'),
    };
  }

  if (query.includes('offline') || query.includes('desktop') || query.includes('install') || query.includes('lease')) {
    return {
      content: tr('ai.chat.fallback.offline'),
      actionUrl: '/dashboard',
      actionLabel: tr('ai.chat.actions.dashboard'),
    };
  }

  // Use the unified local rules + knowledge base engine whenever liveContext
  // is available and the user actually asked a specific question.
  if (liveContext && userPrompt.trim()) {
    const localCtx: DataContext = {
      ...liveContext,
      companyName: liveContext.companyName ?? context.businessName,
      knowledgeBase: liveContext.knowledgeBase ?? KNOWLEDGE_BASE,
    };
    const answer = answerLocally(userPrompt, localCtx);
    const hitGenericUnrecognised = answer.includes('I did not recognise that question')
      || answer.includes('I did not quite catch that');

    if (!hitGenericUnrecognised) {
      const action = inferActionForPrompt(userPrompt);
      return {
        content: answer,
        ...action,
        suggestions: suggestionsFor(userPrompt, localCtx),
        provider: 'ledgr-rules',
      };
    }
  }

  return {
    content: tr('ai.chat.fallback.general', { business: context.businessName }),
    actionUrl: '/insights',
    actionLabel: tr('ai.chat.actions.insights'),
  };
}

/** Sends a message to the Edge Function, falling back to the local live-data engine. */
export async function sendAiChatMessage(
  messages: ChatMessage[],
  context: BusinessContextSnapshot,
  options?: SendAiChatOptions,
): Promise<ChatMessage> {
  const latestUserMessage = messages[messages.length - 1]?.content || '';

  try {
    const { data, error } = await supabase.functions.invoke('ai-chat', {
      body: { messages, context },
    });

    if (!error && data && typeof data === 'object' && typeof data.content === 'string' && data.content) {
      const payload = data as {
        content: string;
        actionUrl?: unknown;
        actionLabel?: unknown;
        suggestions?: unknown;
        provider?: unknown;
      };
      return {
        id: `ai-${Date.now()}`,
        role: 'assistant',
        content: payload.content,
        timestamp: new Date().toISOString(),
        actionUrl: typeof payload.actionUrl === 'string' ? payload.actionUrl : undefined,
        actionLabel: typeof payload.actionLabel === 'string' ? payload.actionLabel : undefined,
        suggestions: Array.isArray(payload.suggestions)
          ? payload.suggestions.filter((s): s is string => typeof s === 'string').slice(0, 4)
          : undefined,
        provider: typeof payload.provider === 'string' ? payload.provider : 'ledgr-ai',
      };
    }
  } catch {
    // Gracefully fall through to the local live-data engine.
  }

  let liveContext: DataContext | undefined = options?.liveContext ?? undefined;
  if (!liveContext && context.businessId && latestUserMessage.trim()) {
    try {
      liveContext = await buildAssistantContext(
        options?.userId ?? null,
        context.businessId,
        'ai',
        options?.branchId ?? null,
      );
    } catch {
      liveContext = { companyName: context.businessName, knowledgeBase: KNOWLEDGE_BASE };
    }
  }

  const response = getIntelligentFallbackResponse(latestUserMessage, context, liveContext);
  return {
    id: `ai-${Date.now()}`,
    role: 'assistant',
    content: response.content,
    timestamp: new Date().toISOString(),
    actionUrl: response.actionUrl,
    actionLabel: response.actionLabel,
    suggestions: response.suggestions,
    provider: response.provider ?? 'ledgr-rules',
  };
}
