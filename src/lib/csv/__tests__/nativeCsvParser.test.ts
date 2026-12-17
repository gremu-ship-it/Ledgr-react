import { describe, expect, it } from 'vitest';
import {
  parseAndValidateCsvText,
  parseRawCsv,
  validateAndMapCsvRows,
} from '@/lib/csv/nativeCsvParser';

describe('parseRawCsv', () => {
  it('parses quoted fields, escaped quotes, embedded newlines, and skips blank lines', () => {
    const csv = 'name,note\r\n"Maize, 50kg","Says ""hello""\nnext line"\r\n\r\nPlain,ok\r\n';
    expect(parseRawCsv(csv)).toEqual([
      ['name', 'note'],
      ['Maize, 50kg', 'Says "hello"\nnext line'],
      ['Plain', 'ok'],
    ]);
  });

  it('strips a leading UTF-8 BOM from the first header cell', () => {
    expect(parseRawCsv('\uFEFFcode,name\n1195,Cash')).toEqual([
      ['code', 'name'],
      ['1195', 'Cash'],
    ]);
  });
});

describe('validateAndMapCsvRows', () => {
  it('validates products using canonical headers, allows blank SKUs, and rejects negative/invalid prices', () => {
    const result = validateAndMapCsvRows(
      ['name', 'sku', 'sale_price', 'purchase_price', 'track_inventory', 'sales_tax_code'],
      [
        ['Sugar 1kg', 'SUG-1', '1200.50', '900', 'true', 'vat_standard'],
        ['No SKU Item', '', '500', '', 'no', ''],
        ['', 'BAD-1', '100', '50', 'false', 'none'],
        ['Bad Price', 'BAD-2', '-5', 'abc', 'maybe', 'bogus'],
      ],
      'products',
    );

    expect(result.fileErrors).toEqual([]);
    expect(result.validRows).toHaveLength(2);
    expect(result.validRows[0]).toMatchObject({
      row_number: 2,
      name: 'Sugar 1kg',
      sku: 'SUG-1',
      sale_price: '1200.50',
      purchase_price: '900',
      track_inventory: true,
      sales_tax_code: 'vat_standard',
    });
    expect(result.validRows[1]).toMatchObject({
      row_number: 3,
      name: 'No SKU Item',
      sku: null,
      sale_price: '500',
      purchase_price: '0',
      track_inventory: false,
      sales_tax_code: 'none',
    });
    expect(result.invalidRows).toHaveLength(2);
    expect(result.invalidRows[0].rowNumber).toBe(4);
    expect(result.invalidRows[0].errors).toContain('Product name is required.');
    expect(result.invalidRows[1].rowNumber).toBe(5);
    expect(result.invalidRows[1].errors.join(' ')).toMatch(/sale_price/);
    expect(result.invalidRows[1].errors.join(' ')).toMatch(/purchase_price/);
    expect(result.invalidRows[1].errors.join(' ')).toMatch(/track_inventory/);
    expect(result.invalidRows[1].errors.join(' ')).toMatch(/sales_tax_code/);
  });

  it('rejects non-canonical legacy alias headers at file level', () => {
    const result = validateAndMapCsvRows(
      ['name', 'sku', 'selling_price', 'cost_price', 'stock_quantity'],
      [['Sugar', 'S-1', '1200', '900', '10']],
      'products',
    );
    expect(result.fileErrors.some((e) => e.includes('selling_price'))).toBe(true);
    expect(result.fileErrors.some((e) => e.includes('cost_price'))).toBe(true);
    expect(result.fileErrors.some((e) => e.includes('stock_quantity'))).toBe(true);
  });

  it('validates fixed_assets using the canonical PR #463 header contract', () => {
    const result = validateAndMapCsvRows(
      [
        'asset_number',
        'name',
        'category',
        'branch',
        'acquisition_date',
        'acquisition_cost',
        'residual_value',
        'useful_life_years',
        'depreciation_method',
        'accumulated_depreciation',
        'location',
        'serial_number',
      ],
      [
        [
          'FA-001',
          'Delivery van',
          'Motor Vehicles',
          'Head Office',
          '2025-04-01',
          '15,000,000.50',
          '1,000,000',
          '5',
          'straight_line',
          '500,000',
          'Yard A',
          'VIN-1',
        ],
        ['FA-002', 'Zero cost', 'Motor Vehicles', '', '2025-04-01', '0', '0', '5', 'straight_line', '0', '', ''],
        ['', 'Missing required fields', '', '', '', '1,23', '', '3.5', 'bogus', '', '', ''],
      ],
      'fixed_assets',
    );

    expect(result.validRows).toHaveLength(1);
    expect(result.validRows[0]).toMatchObject({
      asset_number: 'FA-001',
      name: 'Delivery van',
      category: 'Motor Vehicles',
      branch: 'Head Office',
      acquisition_date: '2025-04-01',
      acquisition_cost: '15000000.50',
      residual_value: '1000000',
      useful_life_years: '5',
      depreciation_method: 'straight_line',
      accumulated_depreciation: '500000',
      location: 'Yard A',
      serial_number: 'VIN-1',
    });
    expect(result.invalidRows).toHaveLength(2);
    expect(result.invalidRows[0].rowNumber).toBe(3);
    expect(result.invalidRows[0].errors[0]).toContain('Invalid acquisition cost');
    expect(result.invalidRows[1].rowNumber).toBe(4);
    expect(result.invalidRows[1].errors).toContain('Asset number is required.');
    expect(result.invalidRows[1].errors).toContain('Category is required.');
    expect(result.invalidRows[1].errors).toContain('Acquisition date is required (use YYYY-MM-DD).');
  });

  it('validates contacts strictly without coercing invalid contact_type to customer', () => {
    const result = validateAndMapCsvRows(
      ['name', 'contact_type', 'email', 'phone', 'tpin', 'vat_number', 'address_line1', 'credit_limit'],
      [
        ['Acme Corp', 'supplier', 'info@acme.com', '+265999', 'TPIN1', 'VAT1', 'Blantyre', '500000'],
        ['Mary Tembo', 'unknown', 'mary@example.com', '', '', '', '', ''],
        ['Staff Member', 'employee', 'staff@example.com', '', '', '', '', ''],
      ],
      'contacts',
    );

    expect(result.fileErrors).toEqual([]);
    expect(result.validRows).toHaveLength(1);
    expect(result.validRows[0]).toMatchObject({
      name: 'Acme Corp',
      contact_type: 'supplier',
      email: 'info@acme.com',
      phone: '+265999',
      tpin: 'TPIN1',
      vat_number: 'VAT1',
      address_line1: 'Blantyre',
      credit_limit: '500000',
      credit_terms_days: '30',
    });
    expect(result.invalidRows).toHaveLength(2);
    expect(result.invalidRows[0].rowNumber).toBe(3);
    expect(result.invalidRows[1].rowNumber).toBe(4);
    expect(result.invalidRows[1].errors[0]).toMatch(/employee/i);
  });

  it('validates accounts strictly with income (rejecting revenue) and canonical subtypes', () => {
    const result = validateAndMapCsvRows(
      ['code', 'name', 'account_type', 'account_subtype'],
      [
        ['1195', 'Branch Cash', 'asset', 'current_asset'],
        ['4195', 'Other Sales', 'income', 'revenue'],
        ['4196', 'Wrong Type', 'revenue', 'revenue'],
        ['9999', 'Bad Subtype', 'equity', 'general'],
      ],
      'accounts',
    );

    expect(result.validRows).toMatchObject([
      { code: '1195', name: 'Branch Cash', account_type: 'asset', account_subtype: 'current_asset', normal_balance: 'debit' },
      { code: '4195', name: 'Other Sales', account_type: 'income', account_subtype: 'revenue', normal_balance: 'credit' },
    ]);
    expect(result.invalidRows).toHaveLength(2);
    expect(result.invalidRows[0].rowNumber).toBe(4);
    expect(result.invalidRows[0].errors[0]).toMatch(/income/);
    expect(result.invalidRows[1].rowNumber).toBe(5);
    expect(result.invalidRows[1].errors[0]).toMatch(/account_subtype/);
  });

  it('reports missing required headers when canonical account columns are absent', () => {
    const result = validateAndMapCsvRows(['code', 'name', 'type'], [['', '', '']], 'accounts');
    expect(result.missingHeaders).toEqual(['account_type']);
    expect(result.invalidRows[0].errors).toHaveLength(3);
  });

  it('parseAndValidateCsvText preserves physical line numbers across blank lines', () => {
    const res = parseAndValidateCsvText('name,sku\n\nOk,A-1\n\n,A-2', 'products');
    expect(res.validRows[0].row_number).toBe(3);
    expect(res.invalidRows[0].rowNumber).toBe(5);
  });
});
