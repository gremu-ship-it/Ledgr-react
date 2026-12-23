import { Navigate, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useDemoMode } from '@/hooks/useDemoMode';
import { DemoNotice } from '@/components/demo/DemoNotice';
import { useState, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  Building2,
  DollarSign,
  User,
  Shield,
  Users,
  CheckCircle,
  AlertCircle,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  Cookie,
  Upload,
  ImageIcon,
  Copy,
  ExternalLink,
  Key,
  ClipboardCheck,
  LogOut,
  Database,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';
import { supabase } from '@/lib/supabase';
import { MFASetup } from '@/components/auth/MFASetup';
import type { Row } from '@/dal/types/database';
import { useCookieConsent } from '@/lib/cookieConsent';
import { DataExportButton } from '@/components/DataExportButton';
import { DeleteAccountSection } from '@/components/DeleteAccountSection';
import { InactivityTimeoutSetting } from '@/components/settings/InactivityTimeoutSetting';
import { WebhookSettings } from '@/components/settings/WebhookSettings';
import { BusinessDataBackup } from '@/components/settings/BusinessDataBackup';
import { BillingTab } from '@/components/billing/BillingTab';
import { TeamManagementPage } from '@/pages/settings/TeamManagementPage';
import { ApprovalsTab } from '@/pages/settings/ApprovalsTab';
import { PlanGate } from '@/components/billing/PlanGate';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  OPERATING_MODELS,
  OPERATING_MODEL_LABELS,
  type OperatingModel,
} from '@/lib/capabilities/profile';
import { getErrorMessage, handleError } from '@/lib/errorHandler';
import { describeFunctionFailure } from '@/lib/edgeFunctionErrors';
import { seedDemoCompanyData, TARGET_DEMO_BUSINESS_ID } from '@/services/demoSeederService';

// ── Helpers ───────────────────────────────────────────────────────────────────

function cls(...classes: (string | false | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

// ── Alert ─────────────────────────────────────────────────────────────────────

function Alert({ type, message }: { type: 'success' | 'error'; message: string }) {
  return (
    <div className={cls(
      'flex items-center gap-2 rounded-lg px-4 py-3 text-sm',
      type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700',
    )}>
      {type === 'success'
        ? <CheckCircle className="h-4 w-4 shrink-0" />
        : <AlertCircle className="h-4 w-4 shrink-0" />}
      {message}
    </div>
  );
}

// ── Input ─────────────────────────────────────────────────────────────────────

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-[#526B80]">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-[#778795]">{hint}</p>}
    </div>
  );
}

function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  disabled?: boolean;
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      className="w-full rounded-lg border border-[#D5DFE6] bg-white px-3 py-2 text-sm text-[#283746] focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-[#F3F6F8] disabled:text-[#778795]"
    />
  );
}

// ── Tab types ─────────────────────────────────────────────────────────────────

type Tab = 'business' | 'financial' | 'profile' | 'security' | 'team' | 'privacy' | 'api' | 'billing' | 'appearance' | 'approvals';
const TAB_VALUES: Tab[] = ['business', 'financial', 'profile', 'security', 'team', 'privacy', 'api', 'billing', 'appearance', 'approvals'];

// Legacy tabs carry hardcoded labels; new tabs MUST provide `labelKey` and
// resolve through i18n (the renderer prefers labelKey when present).
const TABS: { value: Tab; label: string; labelKey?: string; icon: typeof Building2 }[] = [
  { value: 'business', label: 'Business Profile', icon: Building2 },
  { value: 'financial', label: 'Financial Settings', icon: DollarSign },
  { value: 'profile', label: 'User Profile', icon: User },
  { value: 'security', label: 'Security', icon: Shield },
  { value: 'team', label: 'Team Members', icon: Users },
  { value: 'api', label: 'API & Webhooks', icon: Key },
  { value: 'billing', label: 'Billing & Plans', icon: DollarSign },
  { value: 'appearance', label: 'Appearance', icon: Eye },
  { value: 'privacy', label: 'Privacy', icon: Cookie },
  { value: 'approvals', label: '', labelKey: 'settings.approvals.tabTitle', icon: ClipboardCheck },
];

function AppearanceTab() {
  const density = useAppStore((s) => s.density);
  const setDensity = useAppStore((s) => s.setDensity);
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth);
  const orientationLock = useAppStore((s) => s.orientationLock);
  const setOrientationLock = useAppStore((s) => s.setOrientationLock);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Appearance</h2>
        <p className="mt-0.5 text-sm text-gray-500">Customize how Ledgr looks and feels.</p>
      </div>

      <div className="space-y-5">
        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-700">Data Density</h3>
          <p className="mb-3 text-xs text-gray-500">Choose comfortable for spacious tables or compact for power users.</p>
          <div className="flex gap-2">
            {(['comfortable', 'compact'] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDensity(d)}
                className={`rounded-xl border px-4 py-2.5 text-sm font-medium capitalize transition-colors ${density === d ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-700">Sidebar Width</h3>
          <p className="mb-3 text-xs text-gray-500">Drag the sidebar edge or adjust here. Current: {sidebarWidth}px</p>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={200}
              max={360}
              value={sidebarWidth}
              onChange={(e) => setSidebarWidth(Number(e.target.value))}
              className="w-48 accent-brand-500"
            />
            <button onClick={() => setSidebarWidth(256)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50">Reset to 256px</button>
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-700">Screen Orientation</h3>
          <p className="mb-3 text-xs text-gray-500">
            The installed mobile app is locked to portrait so it never rotates. In a mobile browser,
            rotation follows your device unless you lock it here.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setOrientationLock(false);
                try {
                  const s = window.screen as unknown as { orientation?: { unlock: () => void } };
                  if (s?.orientation?.unlock) s.orientation.unlock();
                } catch { /* ignore */ }
              }}
              className={`rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${!orientationLock ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}
            >
              Auto (default)
            </button>
            <button
              onClick={() => {
                setOrientationLock(true);
                try {
                  const s = window.screen as unknown as { orientation?: { lock: (t: string) => Promise<void> } };
                  if (s?.orientation?.lock) s.orientation.lock('portrait').catch(() => {});
                } catch { /* ignore */ }
              }}
              className={`rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${orientationLock ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}
            >
              Lock Portrait
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-gray-100 bg-gray-50 p-4">
          <h4 className="text-sm font-medium text-gray-800">Keyboard Shortcuts</h4>
          <ul className="mt-2 space-y-1 text-xs text-[#778795]">
            <li><kbd className="rounded border bg-white px-1 py-0.5">⌘K</kbd> or <kbd className="rounded border bg-white px-1 py-0.5">Ctrl+K</kbd> — Open command palette</li>
            <li><kbd className="rounded border bg-white px-1 py-0.5">/</kbd> — Also opens command palette</li>
            <li><kbd className="rounded border bg-white px-1 py-0.5">Esc</kbd> — Close modals / menus</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

// ── Business Profile Tab ──────────────────────────────────────────────────────

function BusinessProfileTab({ business }: { business: Row<'businesses'> }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({
    name: business.name ?? '',
    trading_name: business.trading_name ?? '',
    registration_number: business.registration_number ?? '',
    tpin: business.tpin ?? '',
    vat_number: business.vat_number ?? '',
    phone: business.phone ?? '',
    email: business.email ?? '',
    website: business.website ?? '',
    address_line1: business.address_line1 ?? '',
    address_line2: business.address_line2 ?? '',
    city: business.city ?? '',
    country: business.country ?? 'Malawi',
    brand_color: business.brand_color ?? '#1D9E75',
  });
  // `pendingLogoUrl` overrides the business.logo_url only between upload and save.
  // While pendingLogoUrl is undefined we mirror the server value directly, so we
  // don't need a useEffect to sync prop -> state (which would violate the
  // react-hooks v6 set-state-in-effect rule).
  const [pendingLogoUrl, setPendingLogoUrl] = useState<string | null | undefined>(undefined);
  const logoUrl = pendingLogoUrl !== undefined ? pendingLogoUrl : (business.logo_url ?? null);
  const setLogoUrl = (next: string | null) => setPendingLogoUrl(next);

  // The generated Database types predate the organisation-profile migration, so
  // the two profile columns are read through a narrow adapter rather than by
  // widening the shared type.
  const profileRow = business as unknown as { operating_models?: string[] | null };
  const savedOperatingModels = profileRow.operating_models ?? [];
  const [operatingModels, setOperatingModels] = useState<string[]>(savedOperatingModels);
  const currentUser = useAppStore((s) => s.currentUser);

  const operatingModelsMutation = useMutation({
    mutationFn: async () => {
      const saved = await repos.business.updateOperatingModels(business.id, operatingModels);
      // Provision only when Construction is newly added. Removing the model
      // revokes nothing: the site, location and grants stay for a later re-add.
      const constructionAdded = saved.includes('CONSTRUCTION')
        && !savedOperatingModels.includes('CONSTRUCTION');
      let provisionError: Error | null = null;
      if (constructionAdded) {
        try {
          if (!currentUser?.id) throw new Error(t('construction.accounts.ownerRequired'));
          await repos.business.provisionConstructionDefaults(business.id, currentUser.id);
        } catch (err) {
          provisionError = err instanceof Error
            ? err
            : new Error(t('construction.accounts.provisionError'));
        }
      }
      if (saved.includes('CONSTRUCTION')) {
        try {
          await repos.business.provisionConstructionCoaAccounts(business.id);
        } catch (err) {
          provisionError ??= err instanceof Error
            ? err
            : new Error(t('construction.accounts.provisionError'));
        }
      }
      // Manufacturing mirrors Construction exactly: provision only when the
      // model is newly added, and always keep the WIP Inventory account present
      // while the model is selected. Removing the model revokes nothing.
      const manufacturingAdded = saved.includes('MANUFACTURING')
        && !savedOperatingModels.includes('MANUFACTURING');
      if (manufacturingAdded) {
        try {
          if (!currentUser?.id) throw new Error(t('manufacturing.accounts.ownerRequired'));
          await repos.business.provisionManufacturingDefaults(business.id, currentUser.id);
        } catch (err) {
          provisionError ??= err instanceof Error
            ? err
            : new Error(t('manufacturing.accounts.provisionError'));
        }
      }
      if (saved.includes('MANUFACTURING')) {
        try {
          await repos.business.provisionManufacturingCoaAccounts(business.id);
        } catch (err) {
          provisionError ??= err instanceof Error
            ? err
            : new Error(t('manufacturing.accounts.provisionError'));
        }
      }
      return { saved, provisionError, manufacturingProvision: saved.includes('MANUFACTURING') };
    },
    onSuccess: ({ saved, provisionError, manufacturingProvision }) => {
      setOperatingModels(saved);
      // Keep the navigation's organisation-profile source in sync immediately;
      // otherwise the sidebar would only reflect the change after a reload.
      const store = useAppStore.getState();
      const models = saved as OperatingModel[];
      if (store.currentBusiness?.business.id === business.id) {
        store.setCurrentBusiness({
          ...store.currentBusiness,
          business: { ...store.currentBusiness.business, operating_models: models },
        });
      }
      if (store.businesses.length) {
        store.setBusinesses(store.businesses.map((membership) => (
          membership.business.id === business.id
            ? { ...membership, business: { ...membership.business, operating_models: models } }
            : membership
        )));
      }
      queryClient.invalidateQueries({ queryKey: ['business', business.id] });
      setAlert(provisionError
        ? {
            type: 'error',
            message: manufacturingProvision
              ? t('manufacturing.accounts.settingsProvisionWarning')
              : t('construction.accounts.settingsProvisionWarning'),
          }
        : { type: 'success', message: 'Operating models updated.' });
      setTimeout(() => setAlert(null), 6000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  const demoSeederMutation = useMutation({
    mutationFn: () => seedDemoCompanyData(business.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      setAlert({ type: 'success', message: t('settings.demoSeeder.success') });
    },
    onError: (error: unknown) => {
      console.error('[DemoSeeder] Seeding Demo company Ltd failed.', error);
      const detail = getErrorMessage(error);
      const localizedDetail = detail === 'DEMO_SEEDER_ADMIN_REQUIRED'
        ? t('settings.demoSeeder.adminRequired')
        : detail.slice(0, 400);
      setAlert({
        type: 'error',
        message: `${t('settings.demoSeeder.error')} ${t('settings.demoSeeder.errorDetails', { details: localizedDetail })}`,
      });
    },
  });

  function handleDemoSeed() {
    if (!window.confirm(t('settings.demoSeeder.confirm'))) return;
    setAlert(null);
    demoSeederMutation.mutate();
  }

  function set(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  // ── Logo upload ──────────────────────────────────────────────────────────────

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    const validTypes = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'];
    if (!validTypes.includes(file.type)) {
      setAlert({ type: 'error', message: 'Please upload a PNG, JPEG, SVG, or WebP image.' });
      setTimeout(() => setAlert(null), 3000);
      return;
    }

    // Validate file size (max 2MB)
    if (file.size > 2 * 1024 * 1024) {
      setAlert({ type: 'error', message: 'Image must be under 2MB.' });
      setTimeout(() => setAlert(null), 3000);
      return;
    }

    setLogoUploading(true);
    try {
      // Create a unique file path
      const fileExt = file.name.split('.').pop();
      const fileName = `${business.id}/logo-${Date.now()}.${fileExt}`;

      // Upload to Supabase Storage
      const { error: uploadError } = await supabase.storage
        .from('business-logos')
        .upload(fileName, file, { upsert: true });

      if (uploadError) throw uploadError;

      // Get the public URL
      const { data: { publicUrl } } = supabase.storage
        .from('business-logos')
        .getPublicUrl(fileName);

      setLogoUrl(publicUrl);
      setAlert({ type: 'success', message: 'Logo uploaded successfully.' });
      setTimeout(() => setAlert(null), 3000);
    } catch (err) {
      handleError(err, { module: 'SettingsPage', operation: 'uploadLogo', notify: false });
      setAlert({ type: 'error', message: err instanceof Error ? err.message : 'Failed to upload logo.' });
      setTimeout(() => setAlert(null), 3000);
    } finally {
      setLogoUploading(false);
      // Reset file input
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemoveLogo = () => {
    setLogoUrl(null);
  };

  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.name.trim()) throw new Error('Business name is required');
      await repos.business.update(business.id, {
        name: form.name,
        trading_name: form.trading_name || null,
        registration_number: form.registration_number || null,
        tpin: form.tpin || null,
        vat_number: form.vat_number || null,
        phone: form.phone || null,
        email: form.email || null,
        website: form.website || null,
        address_line1: form.address_line1 || null,
        address_line2: form.address_line2 || null,
        city: form.city || null,
        country: form.country || null,
        brand_color: form.brand_color || null,
        logo_url: logoUrl,
      });
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Business profile updated successfully.' });
      queryClient.invalidateQueries({ queryKey: ['business', business.id] });
      queryClient.invalidateQueries({ queryKey: ['business-brand', business.id] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Business Profile</h2>
        <p className="mt-0.5 text-sm text-gray-500">Update your business information and branding.</p>
      </div>

      {alert && <Alert type={alert.type} message={alert.message} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Business Name">
          <Input value={form.name} onChange={(v) => set('name', v)} placeholder="Acme Trading Ltd." />
        </Field>
        <Field label="Trading Name (optional)">
          <Input value={form.trading_name} onChange={(v) => set('trading_name', v)} placeholder="Trading as…" />
        </Field>
        <Field label="Registration Number (optional)">
          <Input value={form.registration_number} onChange={(v) => set('registration_number', v)} placeholder="e.g. 12345/2020" />
        </Field>
        <Field label="TPIN" hint="Your MRA Taxpayer Identification Number">
          <Input value={form.tpin} onChange={(v) => set('tpin', v)} placeholder="e.g. 10000001" />
        </Field>
        <Field label="VAT Number (optional)">
          <Input value={form.vat_number} onChange={(v) => set('vat_number', v)} placeholder="e.g. M001234567" />
        </Field>
        <Field label="Phone">
          <Input value={form.phone} onChange={(v) => set('phone', v)} placeholder="+265 999 123 456" />
        </Field>
        <Field label="Email">
          <Input value={form.email} onChange={(v) => set('email', v)} type="email" placeholder="info@business.mw" />
        </Field>
        <Field label="Website (optional)">
          <Input value={form.website} onChange={(v) => set('website', v)} placeholder="https://business.mw" />
        </Field>
        <Field label="Address Line 1">
          <Input value={form.address_line1} onChange={(v) => set('address_line1', v)} placeholder="Plot 123, Area 18" />
        </Field>
        <Field label="Address Line 2 (optional)">
          <Input value={form.address_line2} onChange={(v) => set('address_line2', v)} placeholder="P.O. Box 456" />
        </Field>
        <Field label="City">
          <Input value={form.city} onChange={(v) => set('city', v)} placeholder="Lilongwe" />
        </Field>
        <Field label="Country">
          <Input value={form.country} onChange={(v) => set('country', v)} placeholder="Malawi" />
        </Field>
        <Field label="Brand Color" hint="Used for invoices, receipts, and app accents">
          <PlanGate
            capability="custom_branding"
            featureName="Custom Branding"
            fallback={
              <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-3 py-2.5 text-xs text-gray-500">
                Custom brand color is an Enterprise feature.{' '}
                <a href="/settings?tab=billing" className="font-medium text-brand-600 hover:underline">
                  Upgrade to unlock
                </a>
                .
              </div>
            }
          >
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={form.brand_color}
                onChange={(e) => set('brand_color', e.target.value)}
                className="h-9 w-16 cursor-pointer rounded-lg border border-gray-300 p-1"
              />
              <Input value={form.brand_color} onChange={(v) => set('brand_color', v)} placeholder="#1D9E75" />
            </div>
            {/* Brand color preview */}
            <div className="mt-2 flex items-center gap-2">
              <span className="text-xs text-gray-500">Preview:</span>
              <div className="flex gap-1">
                {[50, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((shade) => (
                  <div
                    key={shade}
                    className="h-6 w-5 rounded-sm"
                    style={{ backgroundColor: `var(--color-brand-${shade}, #ccc)` }}
                    title={`${shade}`}
                  />
                ))}
              </div>
            </div>
          </PlanGate>
        </Field>
      </div>

      {/* ── Logo Upload ─────────────────────────────────────────────────────── */}
      <div className="border-t border-gray-100 pt-6">
        <h3 className="mb-1 text-sm font-semibold text-gray-700">Business Logo</h3>
        <p className="mb-4 text-xs text-gray-500">
          Upload your business logo to display on invoices, receipts, and the app sidebar.
          Accepted formats: PNG, JPEG, SVG, WebP (max 2MB).
        </p>
        <PlanGate
          capability="custom_branding"
          featureName="Custom Branding"
          fallback={
            <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-6 text-center text-xs text-gray-500">
              Business logo upload is an Enterprise feature.{' '}
              <a href="/settings?tab=billing" className="font-medium text-brand-600 hover:underline">
                Upgrade to unlock
              </a>
              .
            </div>
          }
        >
          <div className="flex items-start gap-4">
            {/* Logo preview */}
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-gray-200 bg-gray-50">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="Business logo"
                  className="h-full w-full object-contain"
                />
              ) : (
                <ImageIcon className="h-8 w-8 text-gray-300" />
              )}
            </div>

            {/* Upload / remove buttons */}
            <div className="flex flex-col gap-2">
              <input
                type="file"
                ref={fileInputRef}
                accept="image/png,image/jpeg,image/svg+xml,image/webp"
                onChange={handleLogoUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={logoUploading}
                className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-[#526B80] shadow-sm hover:bg-gray-50 disabled:opacity-60 transition-colors"
              >
                <Upload className="h-4 w-4" />
                {logoUploading ? 'Uploading…' : logoUrl ? 'Change Logo' : 'Upload Logo'}
              </button>
              {logoUrl && (
                <button
                  type="button"
                  onClick={handleRemoveLogo}
                  className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                  Remove Logo
                </button>
              )}
            </div>
          </div>
        </PlanGate>
      </div>

      {/* ── Operating models ────────────────────────────────────────────────── */}
      <div className="border-t border-gray-100 pt-6">
        <h3 className="mb-1 text-sm font-semibold text-gray-700">Operating Model</h3>
        <p className="mb-4 text-xs text-gray-500">
          Select everything the business does. Each model turns on its matching workflows.
          Construction requires the Enterprise plan; adding it sets up a main site, its stock
          location and the owner&apos;s procurement permissions once. Removing a model does not
          revoke anything, so re-adding it resumes where it left off.
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {OPERATING_MODELS.map((model) => (
            <label
              key={model}
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
            >
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500"
                checked={operatingModels.includes(model)}
                onChange={(e) => setOperatingModels((current) => (
                  e.target.checked
                    ? [...current, model]
                    : current.filter((selected) => selected !== model)
                ))}
              />
              <span>
                {OPERATING_MODEL_LABELS[model]}
                {(model === 'CONSTRUCTION' || model === 'MANUFACTURING') && (
                  <span className="ml-1 text-xs text-gray-500">(Enterprise)</span>
                )}
              </span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => operatingModelsMutation.mutate()}
            disabled={operatingModelsMutation.isPending}
            className="rounded-lg border border-brand-500 px-4 py-2 text-sm font-semibold text-brand-600 hover:bg-brand-50 disabled:opacity-60 transition-colors"
          >
            {operatingModelsMutation.isPending ? 'Saving…' : 'Save Operating Models'}
          </button>
        </div>
      </div>

      <div className="flex justify-end border-t border-gray-100 pt-4">
        <button onClick={() => mutation.mutate()} disabled={mutation.isPending} className="rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">{mutation.isPending ? 'Saving…' : 'Save Changes'}</button>
      </div>

      {business.id === TARGET_DEMO_BUSINESS_ID && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4" aria-labelledby="demo-seeder-heading">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 id="demo-seeder-heading" className="flex items-center gap-2 text-sm font-semibold text-amber-950">
                <Database className="h-4 w-4" aria-hidden="true" />
                {t('settings.demoSeeder.title')}
              </h3>
              <p className="mt-1 text-xs text-amber-900">{t('settings.demoSeeder.description')}</p>
            </div>
            <button
              type="button"
              onClick={handleDemoSeed}
              disabled={demoSeederMutation.isPending}
              className="shrink-0 rounded-lg border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:cursor-wait disabled:opacity-60"
            >
              {demoSeederMutation.isPending ? t('settings.demoSeeder.loading') : t('settings.demoSeeder.action')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

// ── Financial Settings Tab ────────────────────────────────────────────────────

function FinancialSettingsTab({ business }: { business: Row<'businesses'> }) {
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [form, setForm] = useState({
    base_currency: business.base_currency ?? 'MWK',
    financial_year_start: business.financial_year_start ?? '01-01',
    vat_registered: business.vat_registered ?? false,
    invoice_prefix: business.invoice_prefix ?? 'INV',
    invoice_next_number: String(business.invoice_next_number ?? 1),
    expense_prefix: business.expense_prefix ?? 'EXP',
    expense_next_number: String(business.expense_next_number ?? 1),
    payroll_prefix: business.payroll_prefix ?? 'PAY',
    payroll_next_number: String(business.payroll_next_number ?? 1),
    timezone: business.timezone ?? 'Africa/Blantyre',
  });

  function set(field: string, value: string | boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const mutation = useMutation({
    mutationFn: async () => {
      await repos.business.update(business.id, {
        base_currency: form.base_currency as Row<'businesses'>['base_currency'],
        financial_year_start: form.financial_year_start,
        vat_registered: form.vat_registered,
        invoice_prefix: form.invoice_prefix || 'INV',
        invoice_next_number: parseInt(form.invoice_next_number) || 1,
        expense_prefix: form.expense_prefix || 'EXP',
        expense_next_number: parseInt(form.expense_next_number) || 1,
        payroll_prefix: form.payroll_prefix || 'PAY',
        payroll_next_number: parseInt(form.payroll_next_number) || 1,
        timezone: form.timezone,
      });
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Financial settings updated successfully.' });
      queryClient.invalidateQueries({ queryKey: ['business', business.id] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Financial Settings</h2>
        <p className="mt-0.5 text-sm text-gray-500">Configure currency, numbering, and accounting preferences.</p>
      </div>

      {alert && <Alert type={alert.type} message={alert.message} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Functional Currency" hint="Locked after onboarding for IAS 21 consistency. Create a new business if your functional currency changes.">
          <select
            value={form.base_currency}
            disabled
            onChange={(e) => set('base_currency', e.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-gray-50 px-3 py-2 text-sm text-gray-500 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          >
            <option value="MWK">MWK — Malawian Kwacha</option>
            <option value="USD">USD — US Dollar</option>
            <option value="GBP">GBP — British Pound</option>
            <option value="EUR">EUR — Euro</option>
            <option value="ZAR">ZAR — South African Rand</option>
            <option value="KES">KES — Kenyan Shilling</option>
            <option value="TZS">TZS — Tanzanian Shilling</option>
            <option value="ZMW">ZMW — Zambian Kwacha</option>
            <option value="MZN">MZN — Mozambican Metical</option>
          </select>
        </Field>

        <Field label="Financial Year Start" hint="Day-Month format e.g. 01-01 for January">
          <Input value={form.financial_year_start} onChange={(v) => set('financial_year_start', v)} placeholder="01-01" />
        </Field>

        <Field label="Timezone">
          <select
            value={form.timezone}
            onChange={(e) => set('timezone', e.target.value)}
            className="w-full rounded-lg border border-[#D5DFE6] bg-white px-3 py-2 text-sm text-[#283746] focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
          >
            <option value="Africa/Blantyre">Africa/Blantyre (CAT, UTC+2)</option>
            <option value="Africa/Nairobi">Africa/Nairobi (EAT, UTC+3)</option>
            <option value="Africa/Johannesburg">Africa/Johannesburg (SAST, UTC+2)</option>
            <option value="UTC">UTC</option>
          </select>
        </Field>

        <Field label="VAT Registration">
          <div className="flex items-center gap-3 rounded-lg border border-gray-300 px-3 py-2">
            <input
              type="checkbox"
              id="vat_registered"
              checked={form.vat_registered}
              onChange={(e) => set('vat_registered', e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-brand-500 focus:ring-brand-500"
            />
            <label htmlFor="vat_registered" className="text-sm text-gray-700">
              Business is VAT registered (17.5% MRA standard rate)
            </label>
          </div>
        </Field>
      </div>

      <div>
        <h3 className="mb-3 text-sm font-semibold text-gray-700">Document Numbering</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-gray-200 p-4">
            <p className="mb-3 text-sm font-medium text-[#526B80]">Invoices</p>
            <div className="space-y-2">
              <Field label="Prefix">
                <Input value={form.invoice_prefix} onChange={(v) => set('invoice_prefix', v)} placeholder="INV" />
              </Field>
              <Field label="Next Number" hint="e.g. 7 → next invoice is INV-0007">
                <Input value={form.invoice_next_number} onChange={(v) => set('invoice_next_number', v)} type="number" placeholder="1" />
              </Field>
            </div>
          </div>
          <div className="rounded-xl border border-gray-200 p-4">
            <p className="mb-3 text-sm font-medium text-[#526B80]">Expenses</p>
            <div className="space-y-2">
              <Field label="Prefix">
                <Input value={form.expense_prefix} onChange={(v) => set('expense_prefix', v)} placeholder="EXP" />
              </Field>
              <Field label="Next Number">
                <Input value={form.expense_next_number} onChange={(v) => set('expense_next_number', v)} type="number" placeholder="1" />
              </Field>
            </div>
          </div>
          <div className="rounded-xl border border-gray-200 p-4">
            <p className="mb-3 text-sm font-medium text-[#526B80]">Payroll</p>
            <div className="space-y-2">
              <Field label="Prefix">
                <Input value={form.payroll_prefix} onChange={(v) => set('payroll_prefix', v)} placeholder="PAY" />
              </Field>
              <Field label="Next Number">
                <Input value={form.payroll_next_number} onChange={(v) => set('payroll_next_number', v)} type="number" placeholder="1" />
              </Field>
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-end border-t border-gray-100 pt-4">
        <button onClick={() => mutation.mutate()} disabled={mutation.isPending} className="rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">{mutation.isPending ? 'Saving…' : 'Save Changes'}</button>
      </div>
    </div>
  );
}

// ── User Profile Tab ──────────────────────────────────────────────────────────

function UserProfileTab() {
  const navigate = useNavigate();
  const currentUser = useAppStore((s) => s.currentUser);
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [form, setForm] = useState({
    full_name: currentUser?.profile?.full_name ?? '',
  });

  function set(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const mutation = useMutation({
    mutationFn: async () => {
      if (!currentUser?.id) throw new Error('Not authenticated');
      if (!form.full_name.trim()) throw new Error('Full name is required');

      const { error } = await supabase
        .from('user_profiles')
        .update({ full_name: form.full_name } as never)
        .eq('id', currentUser.id);

      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Profile updated successfully.' });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">User Profile</h2>
        <p className="mt-0.5 text-sm text-gray-500">Manage your personal account information.</p>
      </div>

      {alert && <Alert type={alert.type} message={alert.message} />}

      <div className="flex items-center gap-4">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-500 text-xl font-bold text-white">
          {form.full_name
            ? form.full_name.trim().split(/\s+/).map((n) => n[0]).slice(0, 2).join('').toUpperCase()
            : currentUser?.email?.slice(0, 2).toUpperCase() ?? '??'}
        </div>
        <div>
          <p className="text-sm font-medium text-gray-900">{form.full_name || 'Your Name'}</p>
          <p className="text-sm text-gray-500">{currentUser?.email}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Full Name">
          <Input value={form.full_name} onChange={(v) => set('full_name', v)} placeholder="Jane Doe" />
        </Field>
        <Field label="Email Address" hint="Email cannot be changed here — contact support">
          <Input value={currentUser?.email ?? ''} onChange={() => {}} disabled />
        </Field>
      </div>

      <div className="flex justify-end border-t border-gray-100 pt-4">
        <button
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
          className="rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors"
        >
          {mutation.isPending ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      <div className="rounded-xl border border-red-100 bg-red-50 p-4">
        <h3 className="text-sm font-semibold text-red-900">Sign out</h3>
        <p className="mt-1 text-xs text-red-700">End your current session on this device.</p>
        <button
          onClick={async () => {
            await supabase.auth.signOut();
            navigate('/login', { replace: true });
          }}
          className="mt-3 inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-red-700"
        >
          Log out
        </button>
      </div>
    </div>
  );
}

// ── Security Tab ──────────────────────────────────────────────────────────────

function SecurityTab() {
  const isDemo = useDemoMode();
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [form, setForm] = useState({
    current_password: '',
    new_password: '',
    confirm_password: '',
  });

  function set(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  // Password strength
  const strength = (() => {
    const p = form.new_password;
    let score = 0;
    if (p.length >= 8) score++;
    if (p.length >= 12) score++;
    if (/[A-Z]/.test(p) && /[a-z]/.test(p)) score++;
    if (/\d/.test(p)) score++;
    if (/[^A-Za-z0-9]/.test(p)) score++;
    return score;
  })();

  const strengthLabel = ['', 'Weak', 'Fair', 'Good', 'Strong', 'Very Strong'][strength] ?? '';
  const strengthColor = ['', 'bg-red-400', 'bg-orange-400', 'bg-yellow-400', 'bg-brand-400', 'bg-brand-500'][strength] ?? '';

  const mutation = useMutation({
    mutationFn: async () => {
      if (!form.current_password) throw new Error('Enter your current password');
      if (form.new_password.length < 8) throw new Error('New password must be at least 8 characters');
      if (form.new_password !== form.confirm_password) throw new Error('Passwords do not match');

      // Re-authenticate then update
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.email) throw new Error('Not authenticated');

      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: form.current_password,
      });
      if (signInError) throw new Error('Current password is incorrect');

      const { error } = await supabase.auth.updateUser({ password: form.new_password });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Password changed successfully.' });
      setForm({ current_password: '', new_password: '', confirm_password: '' });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  // demo@ledgr.test has no password and no MFA enrolment to manage.
  if (isDemo) return <DemoNotice feature="password" />;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Security</h2>
        <p className="mt-0.5 text-sm text-gray-500">Manage your password and account security.</p>
      </div>

      {alert && <Alert type={alert.type} message={alert.message} />}

      {/* Change Password */}
      <div className="rounded-2xl border border-gray-200 p-5">
        <h3 className="mb-4 text-sm font-semibold text-gray-900">Change Password</h3>
        <div className="space-y-4">
          <Field label="Current Password">
            <div className="relative">
              <input
                type={showCurrent ? 'text' : 'password'}
                value={form.current_password}
                onChange={(e) => set('current_password', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 pr-10 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Field>

          <Field label="New Password">
            <div className="relative">
              <input
                type={showNew ? 'text' : 'password'}
                value={form.new_password}
                onChange={(e) => set('new_password', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 pr-10 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {form.new_password && (
              <div className="mt-2">
                <div className="flex gap-1">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <div
                      key={i}
                      className={cls(
                        'h-1.5 flex-1 rounded-full transition-colors',
                        i <= strength ? strengthColor : 'bg-gray-200',
                      )}
                    />
                  ))}
                </div>
                <p className="mt-1 text-xs text-gray-500">{strengthLabel}</p>
              </div>
            )}
          </Field>

          <Field label="Confirm New Password">
            <div className="relative">
              <input
                type={showConfirm ? 'text' : 'password'}
                value={form.confirm_password}
                onChange={(e) => set('confirm_password', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 pr-10 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {form.confirm_password && form.new_password !== form.confirm_password && (
              <p className="mt-1 text-xs text-red-700">Passwords do not match</p>
            )}
          </Field>

          <div className="flex justify-end">
            <button
              onClick={() => mutation.mutate()}
              disabled={mutation.isPending}
              className="rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors"
            >
              {mutation.isPending ? 'Updating…' : 'Update Password'}
            </button>
          </div>
        </div>
      </div>

      {/* Two-Factor Authentication */}
      <div className="rounded-2xl border border-gray-200 p-5 bg-white">
        <h3 className="mb-2 text-sm font-semibold text-gray-900">Two-Factor Authentication (2FA)</h3>
        <p className="mb-4 text-xs text-gray-500">
          Secure your account with a secondary verification method using a TOTP authenticator app.
        </p>
        <MFASetup />
      </div>

      {/* Session info */}
      <div className="rounded-2xl border border-gray-200 p-5">
        <h3 className="mb-2 text-sm font-semibold text-gray-900">Active Session</h3>
        <p className="text-sm text-gray-500">
          You are currently signed in. To sign out of all devices, use the Sign Out Everywhere option.
        </p>
        <button
          onClick={async () => {
            await supabase.auth.signOut({ scope: 'global' });
            window.location.href = '/login';
          }}
          className="mt-3 rounded-lg border border-red-200 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition-colors"
        >
          Sign Out Everywhere
        </button>
      </div>

      {/* Custom Inactivity Timeout */}
      <InactivityTimeoutSetting />
    </div>
  );
}

// ── Team Members Tab ──────────────────────────────────────────────────────────

/**
 * Legacy role list for the pre-extraction team tab below. The live UI is
 * TeamManagementPage (rendered by this page's `team` tab) with its own
 * ROLE_CONFIG / INVITABLE_ROLES — this list is NOT rendered anywhere today, but
 * it must not drift: it was missing every role added after the POS module
 * (cashier, manager, stock_clerk) plus the mid-2026 additions, so anyone wiring
 * this component back up would silently lose those options from the picker.
 * `staff` is kept because it predates the user_role enum and may still appear
 * on old rows.
 */
const ROLES = [
  'owner',
  'admin',
  'accountant',
  'payroll_manager',
  'supervisor',
  'data_entry',
  'inventory_manager',
  'sales_clerk',
  'auditor',
  'viewer',
  'purchasing_officer',
  'warehouse_worker',
  'sales_manager',
  'customer_service_rep',
  'tax_compliance_officer',
  'treasury_manager',
  'asset_manager',
  'board_member',
  'branch_manager',
  // POS roles (user_role enum values added by 20260920000000_pos_module.sql)
  'manager',
  'cashier',
  'stock_clerk',
  'staff',
] as const;

export function TeamMembersTab({ businessId }: { businessId: string }) {
  const isDemo = useDemoMode();
  const queryClient = useQueryClient();
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteMode, setInviteMode] = useState<'direct' | 'link'>('direct');

  // Direct Add state
  const [directForm, setDirectForm] = useState({ email: '', role: 'viewer' as typeof ROLES[number] });

  // Shareable Link state
  const [linkRole, setLinkRole] = useState<typeof ROLES[number]>('viewer');
  const [linkEmail, setLinkEmail] = useState('');
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const currentUser = useAppStore((s) => s.currentUser);

  type TeamMember = {
    id: string;
    user_id: string;
    role: string;
    is_active: boolean;
    invited_at: string | null;
    accepted_at: string | null;
    invitation_token?: string | null;
    invitation_expires_at?: string | null;
    created_at: string;
    email: string | null;
    full_name: string | null;
    avatar_url: string | null;
    profile?: { full_name: string | null } | null;
  };

  type InvitationLink = {
    id: string;
    email: string | null;
    role: string;
    token: string;
    expires_at: string;
  };

  type InviteResponse = { success: boolean; message: string; error?: string; member?: unknown };

  // Capture the reference time once per mount so this derived render value is stable.
  const [invitationExpiryCheckTime] = useState(() => Date.now());

  function isMemberInviteExpired(m: TeamMember): boolean {
    if (!m.invitation_expires_at) return false;
    const t = new Date(m.invitation_expires_at).getTime();
    return !Number.isNaN(t) && t < invitationExpiryCheckTime;
  }

  const { data: members = [], isLoading } = useQuery<TeamMember[]>({
    queryKey: ['team', businessId],
    queryFn: async () => {
      try {
        const { data, error } = await supabase.functions.invoke('list-team-members', {
          body: { business_id: businessId },
        });
        if (!error && data && typeof data === 'object' && data !== null && !('error' in data) && 'members' in data) {
          return (data as { members: TeamMember[] }).members;
        }
      } catch {
        // fallback
      }

      // Include inactive + expired invitations so owners can clean them up
      const { data: rows, error } = await supabase
        .from('business_users')
        .select('id, user_id, role, is_active, invited_at, accepted_at, invitation_token, invitation_expires_at, created_at')
        .eq('business_id', businessId)
        .order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      type FallbackRow = {
        id: string;
        user_id: string;
        role: string;
        is_active: boolean;
        invited_at: string | null;
        accepted_at: string | null;
        invitation_token: string | null;
        invitation_expires_at: string | null;
        created_at: string;
      };
      const userIds = (rows ?? []).map((r) => r.user_id);
      const { data: profiles } = userIds.length === 0
        ? { data: [] as Array<{ id: string; full_name: string | null }> }
        : await supabase
            .from('user_profiles')
            .select('id, full_name')
            .in('id', userIds);
      const profileMap = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));
      return (rows ?? []).map((row: FallbackRow) => ({
        id: row.id,
        user_id: row.user_id,
        role: row.role,
        is_active: row.is_active,
        invited_at: row.invited_at ?? null,
        accepted_at: row.accepted_at ?? null,
        invitation_token: row.invitation_token,
        invitation_expires_at: row.invitation_expires_at,
        created_at: row.created_at,
        email: null as string | null,
        full_name: profileMap.get(row.user_id) ?? null,
        avatar_url: null,
        profile: null,
      }));
    },
    enabled: Boolean(businessId),
  });

  const activeMembers = members.filter((m) => m.is_active);
  const expiredInviteMembers = members.filter(
    (m) => !m.is_active && Boolean(m.invitation_token) && isMemberInviteExpired(m),
  );
  const inactiveMembers = members.filter(
    (m) => !m.is_active && !m.invitation_token && m.role !== 'owner',
  );

  const { data: activeInvites = [], refetch: refetchInvites } = useQuery<InvitationLink[]>({
    queryKey: ['team-invites', businessId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('business_invitations')
        .select('*')
        .is('accepted_at', null)
        .gt('expires_at', new Date().toISOString())
        .eq('business_id', businessId);
      if (error) throw new Error(error.message);
      return (data ?? []) as InvitationLink[];
    },
    enabled: Boolean(businessId),
  });

  const directInviteMutation = useMutation({
    mutationFn: async () => {
      const email = directForm.email.trim().toLowerCase();
      if (!email) throw new Error('Email is required');
      if (!email.includes('@')) throw new Error('Enter a valid email address');
      const normalizedRole = (directForm.role === 'staff' ? 'accountant' : directForm.role) as string;

      const { data, error, response } = await supabase.functions.invoke<InviteResponse>('invite-team-member', {
        body: {
          business_id: businessId,
          email,
          role: normalizedRole,
        },
      });

      if (error) {
        // The SDK's own message is a constant ("Edge Function returned a
        // non-2xx status code"); the function's explanation is in the body.
        const failure = await describeFunctionFailure('invite-team-member', error, response);
        throw new Error(failure.message);
      }
      if (data?.error) {
        throw new Error(data.message || data.error);
      }
      return data as InviteResponse;
    },
    onSuccess: (data) => {
      setAlert({ type: 'success', message: data?.message || 'Team member added successfully.' });
      setDirectForm({ email: '', role: 'viewer' });
      setShowInvite(false);
      queryClient.invalidateQueries({ queryKey: ['team', businessId] });
      setTimeout(() => setAlert(null), 4000);
    },
    onError: (err: Error) => {
      if (err.message.toLowerCase().includes('no account found') || err.message.includes('USER_NOT_FOUND')) {
        setAlert({
          type: 'error',
          message: `${err.message} Ask them to create an account at ${window.location.origin}/register first.`,
        });
      } else {
        setAlert({ type: 'error', message: err.message });
      }
    },
  });

  const generateLinkMutation = useMutation({
    mutationFn: async () => {
      const normalizedRole = (linkRole === 'staff' ? 'accountant' : linkRole) as string;
      const { data, error, response } = await supabase.functions.invoke('create-invite-link', {
        body: {
          business_id: businessId,
          role: normalizedRole,
          email: linkEmail.trim() || undefined,
          origin: window.location.origin,
        },
      });

      if (error) {
        const failure = await describeFunctionFailure('create-invite-link', error, response);
        throw new Error(failure.message);
      }
      if (data?.error) throw new Error(data.message || data.error);
      return data as { invite_url: string };
    },
    onSuccess: (data) => {
      setGeneratedLink(data.invite_url);
      setAlert({ type: 'success', message: 'Shareable invitation link created!' });
      void refetchInvites();
      setTimeout(() => setAlert(null), 4000);
    },
    onError: (err: Error) => {
      setAlert({ type: 'error', message: err.message });
    },
  });

  const removeRoleMutation = useMutation({
    mutationFn: async (userId: string) => {
      const { error } = await supabase
        .from('business_users')
        .update({
          is_active: false,
          invitation_token: null,
          invitation_expires_at: null,
          updated_at: new Date().toISOString(),
        } as never)
        .eq('business_id', businessId)
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Team member removed.' });
      queryClient.invalidateQueries({ queryKey: ['team', businessId] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  /** Permanently delete expired invitations / inactive roster rows. */
  const permanentRemoveMutation = useMutation({
    mutationFn: async (memberId: string) => {
      const { error: deleteError } = await supabase
        .from('business_users')
        .delete()
        .eq('id', memberId)
        .eq('business_id', businessId);
      if (!deleteError) return;
      // Fallback when RLS only allows soft-delete
      const { error: softError } = await supabase
        .from('business_users')
        .update({
          is_active: false,
          invitation_token: null,
          invitation_expires_at: null,
          updated_at: new Date().toISOString(),
        } as never)
        .eq('id', memberId)
        .eq('business_id', businessId);
      if (softError) throw new Error(deleteError.message || softError.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Member removed from roster.' });
      queryClient.invalidateQueries({ queryKey: ['team', businessId] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  const removeAllExpiredMutation = useMutation({
    mutationFn: async () => {
      const failures: string[] = [];
      for (const m of expiredInviteMembers) {
        const { error: deleteError } = await supabase
          .from('business_users')
          .delete()
          .eq('id', m.id)
          .eq('business_id', businessId);
        if (deleteError) {
          const { error: softError } = await supabase
            .from('business_users')
            .update({
              is_active: false,
              invitation_token: null,
              invitation_expires_at: null,
              updated_at: new Date().toISOString(),
            } as never)
            .eq('id', m.id)
            .eq('business_id', businessId);
          if (softError) failures.push(m.email ?? m.full_name ?? m.id);
        }
      }
      if (failures.length > 0) {
        throw new Error(`Could not remove: ${failures.join(', ')}`);
      }
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Expired invitations removed.' });
      queryClient.invalidateQueries({ queryKey: ['team', businessId] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  const updateRoleMutation = useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: string }) => {
      const { error } = await supabase
        .from('business_users')
        .update({ role } as never)
        .eq('business_id', businessId)
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Role updated.' });
      queryClient.invalidateQueries({ queryKey: ['team', businessId] });
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  const revokeInviteMutation = useMutation({
    mutationFn: async (inviteId: string) => {
      const { error } = await supabase
        .from('business_invitations')
        .delete()
        .eq('id', inviteId);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setAlert({ type: 'success', message: 'Invitation link revoked.' });
      void refetchInvites();
      setTimeout(() => setAlert(null), 3000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  function handleCopy() {
    if (!generatedLink) return;
    navigator.clipboard.writeText(generatedLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleCopyLinkToken(token: string) {
    const link = `${window.location.origin}/accept-invitation?token=${token}`;
    navigator.clipboard.writeText(link);
    setAlert({ type: 'success', message: 'Invitation link copied.' });
    setTimeout(() => setAlert(null), 2000);
  }

  // Inviting a colleague sends real email and creates a real user, so the
  // whole tab is replaced in the demo rather than left to fail on submit.
  if (isDemo) return <DemoNotice feature="invites" />;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900">Team Members</h2>
          <p className="mt-0.5 text-sm text-gray-500">Manage who has access to this business.</p>
        </div>
        <button
          onClick={() => { setShowInvite((v) => !v); setGeneratedLink(null); }}
          className="flex items-center gap-2 rounded-lg bg-brand-500 px-3 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors"
        >
          <Plus className="h-4 w-4" />
          Invite Member
        </button>
      </div>

      {alert && <Alert type={alert.type} message={alert.message} />}

      {/* How it works */}
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-gray-800">
          <Users className="h-4 w-4 text-gray-500" />
          How to add someone
        </h4>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-gray-600">
          <li>Ask the person to create a Ledgr account at <a href={`${window.location.origin}/register`} className="font-medium text-brand-600 hover:text-brand-700">{window.location.origin}/register</a>.</li>
          <li>Once they’ve registered, you can add them directly via email.</li>
          <li>Alternatively, generate a Shareable Invite Link and send it to them.</li>
        </ol>
      </div>

      {showInvite && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-5 space-y-4">
          <div className="flex border-b border-brand-100 pb-2 gap-4">
            <button
              type="button"
              onClick={() => { setInviteMode('direct'); setGeneratedLink(null); }}
              className={cls(
                'pb-1 text-xs font-semibold border-b-2 transition-all',
                inviteMode === 'direct' ? 'border-brand-500 text-brand-600' : 'border-transparent text-gray-500 hover:text-gray-700'
              )}
            >
              Direct Add (Existing User)
            </button>
            <button
              type="button"
              onClick={() => { setInviteMode('link'); setGeneratedLink(null); }}
              className={cls(
                'pb-1 text-xs font-semibold border-b-2 transition-all',
                inviteMode === 'link' ? 'border-brand-500 text-brand-600' : 'border-transparent text-gray-500 hover:text-gray-700'
              )}
            >
              Shareable Invite Link
            </button>
          </div>

          {inviteMode === 'direct' ? (
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-brand-900">Add existing user directly</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-brand-800">User’s email (must already be registered)</label>
                  <input
                    type="email"
                    placeholder="colleague@business.mw"
                    value={directForm.email}
                    onChange={(e) => setDirectForm((f) => ({ ...f, email: e.target.value }))}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-brand-800">Role</label>
                  <select
                    value={directForm.role}
                    onChange={(e) => setDirectForm((f) => ({ ...f, role: e.target.value as typeof ROLES[number] }))}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none capitalize"
                  >
                    {ROLES.filter(r => r !== 'owner').map((r) => (
                      <option key={r} value={r} className="capitalize">{r === 'staff' ? 'Staff (Accountant)' : r.charAt(0).toUpperCase() + r.slice(1).replace('_', ' ')}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={() => directInviteMutation.mutate()}
                  disabled={directInviteMutation.isPending || !directForm.email.trim()}
                  className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 disabled:opacity-60 transition-colors"
                >
                  {directInviteMutation.isPending ? 'Adding…' : 'Add member'}
                </button>
                <button
                  onClick={() => setShowInvite(false)}
                  className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-brand-900">Create shareable invitation link (Business-scoped only)</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-brand-800">Restrict to email (Optional)</label>
                  <input
                    type="email"
                    placeholder="Only this email can accept (Optional)"
                    value={linkEmail}
                    onChange={(e) => setLinkEmail(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-brand-800">Role</label>
                  <select
                    value={linkRole}
                    onChange={(e) => setLinkRole(e.target.value as typeof ROLES[number])}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none capitalize"
                  >
                    {ROLES.filter(r => r !== 'owner').map((r) => (
                      <option key={r} value={r} className="capitalize">{r === 'staff' ? 'Staff (Accountant)' : r.charAt(0).toUpperCase() + r.slice(1).replace('_', ' ')}</option>
                    ))}
                  </select>
                </div>
              </div>

              {generatedLink && (
                <div className="rounded-lg border border-brand-200 bg-white p-3 space-y-1">
                  <span className="block text-xs font-medium text-brand-800">Shareable link (expires in 7 days):</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      readOnly
                      value={generatedLink}
                      className="flex-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-[#778795] select-all focus:outline-none"
                    />
                    <button
                      onClick={handleCopy}
                      className="flex items-center gap-1 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copied ? 'Copied!' : 'Copy'}
                    </button>
                    <a
                      href={generatedLink}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-center rounded-lg border border-gray-200 px-3 py-1.5 hover:bg-gray-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-gray-600" />
                    </a>
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={() => generateLinkMutation.mutate()}
                  disabled={generateLinkMutation.isPending}
                  className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 disabled:opacity-60 transition-colors"
                >
                  {generateLinkMutation.isPending ? 'Generating…' : 'Generate Link'}
                </button>
                <button
                  onClick={() => setShowInvite(false)}
                  className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <p className="text-xs text-brand-600 border-t border-brand-100 pt-3">
            Active invitation links are strictly scoped and restricted to this business only.
          </p>
        </div>
      )}

      {/* Active Shareable invitation links table */}
      {activeInvites.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-gray-900">Active Shareable Invitation Links</h3>
          <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left">Restriction</th>
                  <th scope="col" className="px-4 py-3 text-left">Role</th>
                  <th scope="col" className="px-4 py-3 text-left">Expires</th>
                  <th scope="col" className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {activeInvites.map((lnk) => (
                  <tr key={lnk.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3 text-gray-900 font-medium">
                      {lnk.email ? lnk.email : 'Anyone with link'}
                    </td>
                    <td className="px-4 py-3 text-gray-700 capitalize">
                      {lnk.role.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 text-gray-500">
                      {new Date(lnk.expires_at).toLocaleDateString('en-MW', {
                        day: '2-digit', month: 'short', year: 'numeric',
                      })}
                    </td>
                    <td className="px-4 py-3 text-right flex justify-end gap-2">
                      <button
                        onClick={() => handleCopyLinkToken(lnk.token)}
                        className="text-gray-400 hover:text-brand-600 transition-colors"
                        title="Copy Link"
                      >
                        <Copy className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => {
                          if (confirm('Revoke this shareable invite link?')) {
                            revokeInviteMutation.mutate(lnk.id);
                          }
                        }}
                        disabled={revokeInviteMutation.isPending}
                        className="text-gray-400 hover:text-red-500 transition-colors"
                        title="Revoke Link"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
              <tr>
                <th scope="col" className="px-4 py-3 text-left">Member</th>
                <th scope="col" className="px-4 py-3 text-left">Role</th>
                <th scope="col" className="px-4 py-3 text-left">Joined</th>
                <th scope="col" className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {activeMembers.map((member) => {
                const isSelf = member.user_id === currentUser?.id;
                const displayName = member.full_name || member.profile?.full_name || member.email || 'Unknown User';
                const initialsSource = member.full_name || member.profile?.full_name || member.email || member.user_id || '?';
                const subText = member.email ? `${member.email}` : `${member.user_id.slice(0, 8)}…`;
                return (
                  <tr key={member.user_id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">
                          {initialsSource.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 font-medium text-gray-900">
                            <span className="truncate">{displayName}</span>
                            {isSelf && (
                              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-500">you</span>
                            )}
                          </p>
                          <p className="truncate text-xs text-[#778795]">{subText}{member.email && ` • ${member.user_id.slice(0, 8)}…`}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={member.role}
                        onChange={(e) =>
                          updateRoleMutation.mutate({ userId: member.user_id, role: e.target.value })
                        }
                        disabled={member.role === 'owner' && currentUser?.id !== member.user_id && !activeMembers.some((m) => m.user_id === currentUser?.id && m.role === 'owner')}
                        className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-sm capitalize focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-transparent disabled:border-transparent disabled:font-medium disabled:text-brand-700"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r} className="capitalize">{r === 'staff' ? 'Staff (Accountant)' : r.charAt(0).toUpperCase() + r.slice(1).replace('_', ' ')}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3 text-gray-500">
                      {member.created_at
                        ? new Date(member.created_at).toLocaleDateString('en-MW', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })
                        : '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {member.role !== 'owner' && !isSelf && (
                        <button
                          onClick={() => {
                            if (confirm(`Remove ${member.email || displayName} from this business?`)) {
                              removeRoleMutation.mutate(member.user_id);
                            }
                          }}
                          className="text-gray-400 hover:text-red-500 transition-colors"
                          title="Remove from business"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Expired invitations — owners can purge when the role window has passed */}
      {!isLoading && expiredInviteMembers.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">
                Expired invitations ({expiredInviteMembers.length})
              </h3>
              <p className="text-xs text-gray-500">
                These invitations are past their expiry date and can no longer be accepted.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (confirm(`Permanently remove all ${expiredInviteMembers.length} expired invitation(s)?`)) {
                  removeAllExpiredMutation.mutate();
                }
              }}
              disabled={removeAllExpiredMutation.isPending}
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
            >
              {removeAllExpiredMutation.isPending ? 'Removing…' : 'Remove all expired'}
            </button>
          </div>
          <div className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50/40">
            <table className="w-full text-sm">
              <thead className="bg-amber-50 text-xs font-medium uppercase tracking-wide text-amber-800/70">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left">Invitee</th>
                  <th scope="col" className="px-4 py-3 text-left">Role</th>
                  <th scope="col" className="px-4 py-3 text-left">Expired</th>
                  <th scope="col" className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100">
                {expiredInviteMembers.map((member) => {
                  const displayName = member.full_name || member.email || 'Invited user';
                  return (
                    <tr key={member.id}>
                      <td className="px-4 py-3 font-medium text-gray-800">{displayName}</td>
                      <td className="px-4 py-3 capitalize text-gray-600">{member.role.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-3 text-amber-800">
                        {member.invitation_expires_at
                          ? new Date(member.invitation_expires_at).toLocaleDateString('en-MW', {
                              day: '2-digit', month: 'short', year: 'numeric',
                            })
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm(`Permanently remove expired invitation for ${displayName}?`)) {
                              permanentRemoveMutation.mutate(member.id);
                            }
                          }}
                          disabled={permanentRemoveMutation.isPending}
                          className="text-gray-400 hover:text-red-500 transition-colors disabled:opacity-50"
                          title="Remove expired invitation"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Inactive / previously removed members */}
      {!isLoading && inactiveMembers.length > 0 && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">
              Inactive members ({inactiveMembers.length})
            </h3>
            <p className="text-xs text-gray-500">
              Previously removed members. Permanently delete them from the roster if needed.
            </p>
          </div>
          <div className="overflow-hidden rounded-2xl border border-gray-200 bg-gray-50">
            <table className="w-full text-sm">
              <thead className="bg-gray-100 text-xs font-medium uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left">Member</th>
                  <th scope="col" className="px-4 py-3 text-left">Role</th>
                  <th scope="col" className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {inactiveMembers.map((member) => {
                  const displayName = member.full_name || member.email || 'Unknown user';
                  return (
                    <tr key={member.id}>
                      <td className="px-4 py-3 text-gray-700">
                        <p className="font-medium">{displayName}</p>
                        {member.email && member.full_name && (
                          <p className="text-xs text-gray-500">{member.email}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 capitalize text-gray-500">{member.role.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm(`Permanently remove ${displayName} from the roster?`)) {
                              permanentRemoveMutation.mutate(member.id);
                            }
                          }}
                          disabled={permanentRemoveMutation.isPending}
                          className="text-gray-400 hover:text-red-500 transition-colors disabled:opacity-50"
                          title="Permanently remove member"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Privacy Tab ───────────────────────────────────────────────────────────────
// Matches the pattern of the other tabs (h2 title, no outer page wrapper —
// SettingsPage already provides the bordered card container).

const DATA_CATEGORIES = [
  {
    title: 'Account information',
    items: ['Full name', 'Email address', 'Phone number (optional)', 'Preferred currency', 'Sign-in history'],
  },
  {
    title: 'Business financial data',
    items: [
      'Income, invoices, and customer contacts',
      'Expenses, bills, and supplier contacts',
      'Payroll and employee records (for businesses you own)',
      'Inventory, products, and stock movements',
      'Chart of accounts and journal entries',
      'Fixed assets and depreciation records',
    ],
  },
  {
    title: 'Usage & technical data',
    items: [
      'Login timestamps and device/browser information',
      'Audit log of actions taken within your businesses (for accountability and security)',
    ],
  },
];

function ToggleRow({
  title,
  description,
  checked,
  onChange,
  disabled,
  disabledLabel,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  disabledLabel?: string;
}) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-gray-100 bg-gray-50 px-4 py-3">
      <div className="pr-4">
        <p className="text-sm font-medium text-gray-800">{title}</p>
        <p className="text-xs text-gray-500">{description}</p>
      </div>
      {disabled ? (
        <span className="shrink-0 rounded-full bg-gray-200 px-2.5 py-0.5 text-xs font-medium text-gray-500">
          {disabledLabel ?? 'Always on'}
        </span>
      ) : (
        <button
          onClick={() => onChange?.(!checked)}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-brand-500' : 'bg-gray-300'}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      )}
    </div>
  );
}

function PrivacyTab() {
  const { consent, updateConsent, hasDecided } = useCookieConsent();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const analytics = consent?.analytics ?? false;
  const marketing = consent?.marketing ?? false;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Privacy</h2>
        <p className="mt-0.5 text-sm text-gray-500">What we collect, and how it's used.</p>
      </div>

      {/* What data is collected */}
      <div>
        <h3 className="mb-3 text-sm font-semibold text-gray-700">Data we collect</h3>
        <div className="space-y-4">
          {DATA_CATEGORIES.map((cat) => (
            <div key={cat.title}>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">{cat.title}</p>
              <ul className="space-y-1">
                {cat.items.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-gray-600">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-gray-300" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {/* Cookie / tracking preferences */}
      <div className="border-t border-gray-100 pt-6">
        <h3 className="mb-1 text-sm font-semibold text-gray-700">Cookie preferences</h3>
        <p className="mb-4 text-xs text-gray-500">
          {hasDecided
            ? `Last updated ${new Date(consent!.decidedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })}.`
            : "You haven't set a preference yet — choices below default to off until saved."}
        </p>
        <div className="space-y-3">
          <ToggleRow
            title="Essential"
            description="Required for sign-in and core functionality."
            checked
            disabled
          />
          <ToggleRow
            title="Analytics"
            description="Helps us understand how Ledgr is used. No analytics tool is live yet — this controls whether one would be allowed to run if added in future."
            checked={analytics}
            onChange={(v) => updateConsent(v, marketing)}
          />
          <ToggleRow
            title="Marketing"
            description="Used for tailored offers and communications."
            checked={marketing}
            onChange={(v) => updateConsent(analytics, v)}
          />
        </div>
      </div>

      {/* Per-business backup */}
      <div className="border-t border-gray-100 pt-6">
        <BusinessDataBackup />
      </div>

      {/* Data export (Right to Portability) */}
      <div className="border-t border-gray-100 pt-6">
        <DataExportButton />
      </div>

      {/* Account deletion (Right to Erasure) */}
      <div className="border-t border-gray-100 pt-6">
        <DeleteAccountSection />
      </div>

      {/* Data Retention Policy */}
      <div className="border-t border-gray-100 pt-6">
        <div className="rounded-2xl border border-gray-200 bg-white p-5">
          <h3 className="mb-1 text-sm font-semibold text-gray-900">Data retention policy</h3>
          <p className="mb-3 text-xs text-gray-500">
            In compliance with Malawi tax law and international accounting standards, financial records
            (journals, invoices, payroll, etc.) are retained for a minimum of 7 years. After this period,
            records will be archived to cold storage (read-only, encrypted, planned feature). Personal data is
            handled according to your deletion request above.
          </p>
          <p className="text-[10px] text-gray-700">
            Archiving is a planned feature. You can request early archival of
            specific periods by contacting support.
          </p>
        </div>
      </div>

      {/* Privacy Policy Generator */}
      <div className="border-t border-gray-100 pt-6">
        <div className="rounded-2xl border border-gray-200 bg-white p-5">
          <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold text-gray-900">
            Privacy policy generator
          </h3>
          <p className="mb-4 text-xs text-gray-500">
            Generate a tailored privacy policy for your business (auto-filled with your business name and Malawi jurisdiction).
          </p>

          <button
            onClick={() => {
              const bizName = currentBusiness?.business?.name || 'Your Business';
              const policy = `# Privacy Policy for ${bizName}

**Effective Date:** ${new Date().toLocaleDateString('en-GB')}

${bizName} ("we", "us", "our") operates the Ledgr accounting platform in Malawi.

## Information We Collect
We collect account information, business financial records, and usage data as described in the in-app Privacy settings.

## How We Use Your Data
- To provide and improve the Ledgr service
- To comply with Malawi Revenue Authority (MRA) requirements
- For security, audit logging, and fraud prevention

## Data Retention
Financial records are retained for 7 years as required by law, then archived to cold storage (planned feature).

## Your Rights
You have the right to access, portability, and erasure of your personal data (see Settings → Privacy).

## Contact
For privacy requests, email privacy@ledgr.app or use the in-app tools.

*This policy was generated for ${bizName} (Malawi).*
`;
              const blob = new Blob([policy], { type: 'text/markdown' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${bizName.toLowerCase().replace(/\s+/g, '-')}-privacy-policy.md`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
            }}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 transition-colors"
          >
            Generate &amp; Download Privacy Policy
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Settings Page ────────────────────────────────────────────────────────

export function SettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id;
  const [signingOut, setSigningOut] = useState(false);
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get('tab') as Tab | null;
  const [activeTab, setActiveTab] = useState<Tab>(
    location.pathname === '/settings/approvals'
      ? 'approvals'
      : tabParam && TAB_VALUES.includes(tabParam) ? tabParam : 'business',
  );

  // Keep the active tab in sync if the ?tab= query param changes after mount
  // (e.g. navigating here again from a different "Upgrade plan" link, which
  // doesn't remount this component since the pathname is unchanged).
  // Adjusting state directly during render (rather than in a useEffect) per
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  const [lastSeenTabParam, setLastSeenTabParam] = useState(tabParam);
  if (tabParam !== lastSeenTabParam) {
    setLastSeenTabParam(tabParam);
    if (tabParam && TAB_VALUES.includes(tabParam)) {
      setActiveTab(tabParam);
    }
  }
  const selectedTab: Tab = location.pathname === '/settings/approvals'
    ? 'approvals'
    : activeTab === 'approvals' && tabParam !== 'approvals' ? 'business' : activeTab;

  const { data: business, isLoading } = useQuery({
    queryKey: ['business', businessId],
    queryFn: () => repos.business.findById(businessId!),
    enabled: Boolean(businessId),
  });

  function handleTabSelect(tab: Tab) {
    setActiveTab(tab);
    if (tab === 'approvals') navigate('/settings/approvals');
    else if (location.pathname === '/settings/approvals') navigate(`/settings?tab=${tab}`);
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await supabase.auth.signOut();
    } finally {
      navigate('/login', { replace: true });
    }
  }

  // Locations moved out of Settings into the Organisation nav (/locations,
  // labelled "Sites" in the construction/manufacturing vocabulary). Old links
  // and bookmarks keep working.
  if (searchParams.get('tab') === 'locations') {
    return <Navigate to="/locations" replace />;
  }

  if (!businessId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-sm text-gray-500">No business selected.</p>
      </div>
    );
  }

  return (
    <div className="ledgr-specialised-workspace settings-workspace">
      <PageHeader
        title="Settings"
        description="Manage your business and account preferences"
        className="mb-6"
      />

      <div className="flex flex-col gap-6 lg:flex-row">
        {/* Sidebar nav */}
        <aside className="w-full lg:w-56 shrink-0">
          <nav className="space-y-1">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.value}
                  onClick={() => handleTabSelect(tab.value)}
                  className={cls(
                    'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-left',
                    selectedTab === tab.value
                      ? 'bg-brand-50 text-brand-700'
                      : 'text-[#526B80] hover:bg-[#F3F6F8] hover:text-[#283746]',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {tab.labelKey ? t(tab.labelKey) : tab.label}
                </button>
              );
            })}

            {/* Log out — always visible at the bottom of the settings nav */}
            <div className="mt-3 border-t border-gray-100 pt-3">
              <button
                onClick={handleSignOut}
                disabled={signingOut}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-red-600 transition-colors hover:bg-red-50 text-left disabled:opacity-60"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                {signingOut ? 'Logging out…' : 'Log out'}
              </button>
            </div>
          </nav>
        </aside>

        {/* Tab content */}
        <div className="flex-1 min-w-0">
          <div className="rounded-lg border border-[#E1E8ED] bg-white p-5 shadow-sm">
            {isLoading ? (
              <div className="space-y-4">
                {[...Array(4)].map((_, i) => (
                  <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />
                ))}
              </div>
            ) : (
              <>
                {selectedTab === 'business' && business && (
                  <BusinessProfileTab business={business} />
                )}
                {selectedTab === 'financial' && business && (
                  <FinancialSettingsTab business={business} />
                )}
                {selectedTab === 'profile' && <UserProfileTab />}
                {selectedTab === 'security' && <SecurityTab />}
                {selectedTab === 'team' && <TeamManagementPage />}
                {selectedTab === 'api' && (
                  <PlanGate capability="webhooks" featureName="API & Webhooks" fallback="lock">
                    <WebhookSettings />
                  </PlanGate>
                )}
                {selectedTab === 'billing' && <BillingTab />}
                {selectedTab === 'appearance' && <AppearanceTab />}
                {selectedTab === 'privacy' && <PrivacyTab />}
                {selectedTab === 'approvals' && <ApprovalsTab />}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
