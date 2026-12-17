// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CsvImportModal } from '@/components/common/CsvImportModal';
import { MasterDataImportError } from '@/services/masterDataImportService';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

afterEach(() => {
  cleanup();
});

const csvFile = (content: string, name = 'import.csv') =>
  new File([content], name, { type: 'text/csv' });

describe('CsvImportModal', () => {
  it('auto-switches to Errors and blocks import whenever any row is invalid', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined);
    render(
      <CsvImportModal
        isOpen
        onClose={vi.fn()}
        entityType="products"
        title="Import Products"
        onImport={onImport}
      />,
    );

    const input = screen.getByLabelText('csvImport.dropzone');
    fireEvent.change(input, {
      target: {
        files: [csvFile('name,sku,sale_price\nWidget,W-1,1500\nBroken,W-2,-10')],
      },
    });

    await waitFor(() => {
      expect(screen.getByText('csvImport.tabValid:{"count":1}')).toBeTruthy();
      expect(screen.getByText('csvImport.tabErrors:{"count":1}')).toBeTruthy();
    });

    // Errors tab is selected automatically so the user sees the blocker.
    expect(screen.getByText(/sale_price must be a non-negative number/i)).toBeTruthy();

    const submit = screen.getByRole('button', {
      name: 'csvImport.importAction:{"count":1}',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(onImport).not.toHaveBeenCalled();
  });

  it('imports all rows when valid and invokes onDownloadTemplate when provided', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined);
    const onDownloadTemplate = vi.fn();
    render(
      <CsvImportModal
        isOpen
        onClose={vi.fn()}
        entityType="products"
        title="Import Products"
        onImport={onImport}
        onDownloadTemplate={onDownloadTemplate}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /csvImport\.downloadTemplate/i }));
    expect(onDownloadTemplate).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText('csvImport.dropzone');
    fireEvent.change(input, {
      target: {
        files: [csvFile('name,sku,sale_price\nWidget,W-1,1500')],
      },
    });

    const submit = (await screen.findByRole('button', {
      name: 'csvImport.importAction:{"count":1}',
    })) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() => {
      expect(onImport).toHaveBeenCalledWith([
        expect.objectContaining({
          row_number: 2,
          name: 'Widget',
          sku: 'W-1',
          sale_price: '1500',
          purchase_price: '0',
        }),
      ]);
    });
  });

  it('blocks import when file-level header errors are present (e.g. opening_quantity)', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined);
    render(
      <CsvImportModal
        isOpen
        onClose={vi.fn()}
        entityType="products"
        title="Import Products"
        onImport={onImport}
      />,
    );

    fireEvent.change(screen.getByLabelText('csvImport.dropzone'), {
      target: {
        files: [csvFile('name,opening_quantity\nWidget,')],
      },
    });

    await waitFor(() => {
      expect(screen.getByText(/opening_quantity/i)).toBeTruthy();
    });

    const submit = screen.getByRole('button', {
      name: 'csvImport.importAction:{"count":1}',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it('surfaces real redacted server errors instead of swallowing them', async () => {
    const onImport = vi.fn().mockRejectedValue(
      new MasterDataImportError('Import rejected: duplicate SKU.', [
        { row: 2, message: 'SKU "W-1" already exists in this business.' },
        { row: 3, message: 'SKU "W-2" already exists in this business.' },
      ]),
    );
    render(
      <CsvImportModal
        isOpen
        onClose={vi.fn()}
        entityType="products"
        title="Import Products"
        onImport={onImport}
      />,
    );

    fireEvent.change(screen.getByLabelText('csvImport.dropzone'), {
      target: {
        files: [csvFile('name,sku\nWidget,W-1\nGadget,W-2')],
      },
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'csvImport.importAction:{"count":2}' }),
    );

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Import rejected: duplicate SKU.');
      expect(alert.textContent).toContain('Row 2: SKU "W-1" already exists');
      expect(alert.textContent).toContain('Row 3: SKU "W-2" already exists');
    });
  });

  it('rejects non-CSV files before parsing', () => {
    render(
      <CsvImportModal
        isOpen
        onClose={vi.fn()}
        entityType="products"
        title="Import Products"
        onImport={vi.fn()}
      />,
    );

    const input = screen.getByLabelText('csvImport.dropzone');
    fireEvent.change(input, {
      target: { files: [new File(['{}'], 'data.json', { type: 'application/json' })] },
    });

    expect(screen.getByRole('alert').textContent).toContain('csvImport.invalidFile');
  });
});
