import { useEffect } from 'react';
import { applyBrandColors } from '@/lib/brandColors';
import { usePartner } from './PartnerContext';

/**
 * Applies partner identity to the document title and favicon. Global colour
 * application is optional so authenticated product surfaces can keep the
 * Ledgr design system while auth and partner onboarding surfaces remain
 * fully white-labelled.
 */
export function usePartnerTheme(enabled = true, applyGlobalColors = true) {
  const { partner, branding } = usePartner();

  useEffect(() => {
    if (!enabled || !partner) return;
    if (applyGlobalColors) applyBrandColors(branding.primaryColour);
    document.title = branding.appName;

    if (branding.logoUrl) {
      const link =
        (document.querySelector("link[rel~='icon']") as HTMLLinkElement | null) ??
        (() => {
          const el = document.createElement('link');
          el.rel = 'icon';
          document.head.appendChild(el);
          return el;
        })();
      link.href = branding.logoUrl;
    }
  }, [enabled, applyGlobalColors, partner, branding.primaryColour, branding.appName, branding.logoUrl]);

  return branding;
}
