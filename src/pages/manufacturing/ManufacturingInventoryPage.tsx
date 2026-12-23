import { useTranslation } from 'react-i18next';
import { WarehousePage } from '@/pages/WarehousePage';
import { ManufacturingWorkspaceTabs } from './ManufacturingWorkspaceTabs';

export default function ManufacturingInventoryPage() {
  const { t } = useTranslation();
  return (
    <div className="ledgr-specialised-workspace manufacturing-workspace">
      <div className="mx-auto max-w-[1440px] px-4 pt-6 sm:px-6">
        <ManufacturingWorkspaceTabs />
        <p className="sr-only">{t('manufacturing.workspaceTabs.inventory')}</p>
      </div>
      <WarehousePage />
    </div>
  );
}
