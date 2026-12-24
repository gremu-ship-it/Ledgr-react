import { useQuery } from '@tanstack/react-query';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';

const DEFAULT_BRAND_COLOR = '#367FAF'; // Ledgr institutional blue; tenant colour is retained as business data.

/**
 * Loads the current business identity for use in branded documents and
 * business-specific surfaces.
 *
 * Important: this hook intentionally does not write global CSS variables.
 * Ledgr's application chrome owns its product palette inside .ledgr-app-shell.
 * Partner branding may own the document-level palette outside that shell,
 * while a business's brand_color is consumed explicitly by document builders.
 * Keeping these responsibilities separate prevents hook mount order from
 * changing the accounting workspace theme.
 */
export function useBrandTheme() {
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id;

  const { data: business } = useQuery({
    queryKey: ['business-brand', businessId],
    queryFn: () => repos.business.findById(businessId!),
    enabled: Boolean(businessId),
    staleTime: 5 * 60_000, // 5 minutes
  });

  const brandColor = business?.brand_color ?? DEFAULT_BRAND_COLOR;
  const logoUrl = business?.logo_url ?? null;
  const businessName = business?.name ?? currentBusiness?.business?.name ?? 'Ledgr';
  const tradingName = business?.trading_name ?? null;

  return {
    brandColor,
    logoUrl,
    businessName,
    tradingName,
    business,
  };
}
