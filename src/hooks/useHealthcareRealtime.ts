import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import type { TableName } from '@/dal/types/database';

/**
 * Subscribe to live changes on healthcare queue/order tables for the active
 * tenant and invalidate React Query caches immediately.
 */
export function useHealthcareRealtime(
  businessId: string | null | undefined,
  tables: readonly TableName[] = ['patient_visits'],
  channelSuffix = 'queue',
): void {
  const queryClient = useQueryClient();
  const tableKey = tables.join(',');

  useEffect(() => {
    if (!businessId || typeof supabase.channel !== 'function') return;

    let channel = supabase.channel(`hc:${channelSuffix}:${businessId}`);
    for (const table of tableKey.split(',').filter(Boolean)) {
      channel = channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: `business_id=eq.${businessId}`,
        },
        () => {
          void queryClient.invalidateQueries({ queryKey: ['healthcare'] });
        },
      );
    }

    channel.subscribe();

    return () => {
      if (typeof supabase.removeChannel === 'function') {
        void supabase.removeChannel(channel);
      }
    };
  }, [businessId, channelSuffix, queryClient, tableKey]);
}
