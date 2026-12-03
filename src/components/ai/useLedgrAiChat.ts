import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store/useAppStore';
import { buildAssistantContext } from '@/lib/ai/context';
import type { DataContext } from '@/lib/ai/types';
import {
  getContextualPromptChips,
  sendAiChatMessage,
  type BusinessContextSnapshot,
  type ChatMessage,
} from '@/services/aiChatService';

let sequence = 0;
const nextId = () => {
  sequence += 1;
  return `chat-${sequence}`;
};

/** Shared conversational state for the drawer and the embedded console. */
export function useLedgrAiChat() {
  const { t } = useTranslation();
  const location = useLocation();
  const business = useAppStore((s) => s.currentBusiness?.business);
  const currentUser = useAppStore((s) => s.currentUser);

  const context = useMemo<BusinessContextSnapshot>(() => ({
    businessId: business?.id ?? '',
    businessName: business?.name ?? t('ai.yourBusiness'),
    currency: business?.base_currency ?? 'MWK',
    operatingModels: [...(business?.operating_models ?? [])],
    plan: business?.plan_tier ?? 'free',
    currentRoute: location.pathname,
  }), [business, location.pathname, t]);

  const welcome = useMemo<ChatMessage>(() => ({
    id: 'chat-welcome',
    role: 'assistant',
    content: t('ai.chat.welcome', { business: context.businessName }),
    timestamp: new Date().toISOString(),
  }), [context.businessName, t]);

  const [messages, setMessages] = useState<ChatMessage[]>(() => [welcome]);
  const [input, setInput] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dynamicChips, setDynamicChips] = useState<string[] | null>(null);
  const [liveContext, setLiveContext] = useState<DataContext | null>(null);
  const loadedBusinessRef = useRef<string>('');
  const userId = currentUser?.id ?? null;

  useEffect(() => {
    const businessId = context.businessId;
    if (!businessId) {
      loadedBusinessRef.current = '';
      return;
    }
    if (loadedBusinessRef.current === businessId) return;

    let cancelled = false;
    void buildAssistantContext(userId, businessId, 'ai')
      .then((ctx) => {
        if (!cancelled) {
          loadedBusinessRef.current = businessId;
          setLiveContext(ctx);
        }
      })
      .catch(() => {
        if (!cancelled) setLiveContext(null);
      });

    return () => {
      cancelled = true;
    };
  }, [context.businessId, userId]);

  const activeLiveContext = context.businessId ? liveContext : null;
  const routeChips = useMemo(() => getContextualPromptChips(location.pathname), [location.pathname]);
  const chips = dynamicChips && dynamicChips.length > 0 ? dynamicChips : routeChips;

  const send = useCallback(async (text: string) => {
    const question = text.trim();
    if (!question || isThinking) return;

    const userMessage: ChatMessage = {
      id: nextId(),
      role: 'user',
      content: question,
      timestamp: new Date().toISOString(),
    };
    const conversation = [...messages, userMessage];
    setMessages(conversation);
    setInput('');
    setError(null);
    setIsThinking(true);
    try {
      const reply = await sendAiChatMessage(conversation, context, {
        userId,
        liveContext: activeLiveContext,
      });
      setMessages((current) => [...current, reply]);
      if (reply.suggestions && reply.suggestions.length > 0) {
        setDynamicChips(reply.suggestions);
      }
    } catch {
      const failure: ChatMessage = {
        id: nextId(),
        role: 'assistant',
        content: t('ai.chat.error'),
        timestamp: new Date().toISOString(),
      };
      setMessages((current) => [...current, failure]);
      setError(t('ai.chat.error'));
    } finally {
      setIsThinking(false);
    }
  }, [activeLiveContext, context, isThinking, messages, t, userId]);

  const clear = useCallback(() => {
    setMessages([{ ...welcome, id: nextId() }]);
    setInput('');
    setError(null);
    setIsThinking(false);
    setDynamicChips(null);
  }, [welcome]);

  return {
    messages,
    input,
    setInput,
    send,
    clear,
    isThinking,
    error,
    chips,
    hasDynamicChips: Boolean(dynamicChips && dynamicChips.length > 0),
    hasLiveBooks: Boolean(activeLiveContext?.data?.kpis),
    context,
    isEnterprise: business?.plan_tier === 'enterprise',
  };
}
