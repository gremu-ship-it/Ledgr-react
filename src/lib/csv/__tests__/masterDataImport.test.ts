import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_EXAMPLE_ROWS,
  ACCOUNT_IMPORT_HEADERS,
  CONTACT_EXAMPLE_ROWS,
  CONTACT_IMPORT_HEADERS,
  MASTER_DATA_IMPORT_MAX_ROWS,
  PRODUCT_EXAMPLE_ROWS,
  PRODUCT_IMPORT_HEADERS,
  parseMasterDataCsv,
  validateMasterDataBatch,
} from '@/lib/csv/masterDataImport';
import { IMPORT_TEMPLATES } from '@/services/dataImportService';

describe('masterDataImport contract', () => {
  it('matches IMPORT_TEMPLATES headers exactly and removes opening_quantity/opening_cost from products', () => {
    expect(IMPORT_TEMPLATES.products.headers).toEqual([...PRODUCT_IMPORT_HEADERS]);
    expect(IMPORT_TEMPLATES.products.headers).not.toContain('opening_quantity');
    expect(IMPORT_TEMPLATES.products.headers).not.toContain('opening_cost');
    expect(IMPORT_TEMPLATES.products.systemMappings).toBeUndefined();

    expect(IMPORT_TEMPLATES.contacts.headers).toEqual([...CONTACT_IMPORT_HEADERS]);
    expect(IMPORT_TEMPLATES.contacts.systemMappings).toBeUndefined();

    expect(IMPORT_TEMPLATES.chart_of_accounts.headers).toEqual([...ACCOUNT_IMPORT_HEADERS]);
    expect(IMPORT_TEMPLATES.chart_of_accounts.systemMappings).toBeUndefined();
  });

  it('shipped example rows pass strict validation cleanly', () => {
    const products = validateMasterDataBatch(
      PRODUCT_IMPORT_HEADERS,
      PRODUCT_EXAMPLE_ROWS.map((data, i) => ({ rowNumber: i + 2, data })),
      'products',
    );
    expect(products.hasErrors).toBe(false);
    expect(products.validRows).toHaveLength(2);
    expect(products.validRows[0].mapped.category).toBeNull();

    const contacts = validateMasterDataBatch(
      CONTACT_IMPORT_HEADERS,
      CONTACT_EXAMPLE_ROWS.map((data, i) => ({ rowNumber: i + 2, data })),
      'contacts',
    );
    expect(contacts.hasErrors).toBe(false);
    expect(contacts.validRows).toHaveLength(2);

    const accounts = validateMasterDataBatch(
      ACCOUNT_IMPORT_HEADERS,
      ACCOUNT_EXAMPLE_ROWS.map((data, i) => ({ rowNumber: i + 2, data })),
      'accounts',
      { existingKeys: new Set(['1100', '1110', '2110', '2111', '4100']) },
    );
    expect(accounts.hasErrors).toBe(false);
    expect(accounts.validRows).toHaveLength(2);
  });

  it('preserves exact 1-based physical line numbers across blank lines, BOM, and multi-line quoted cells', () => {
    const csv =
      '\uFEFFname,sku,description\r\n' +
      '\r\n' +
      'Item A,SKU-1,"Line one\r\nLine two"\r\n' +
      '\r\n' +
      ',SKU-2,Missing name on line 6\r\n';
    const parsed = parseMasterDataCsv(csv);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.headers).toEqual(['name', 'sku', 'description']);
    expect(parsed.rows.map((r) => r.rowNumber)).toEqual([3, 6]);
    expect(parsed.rows[0].data.description).toBe('Line one\nLine two');
  });

  it('flags unclosed quotes and extra non-empty trailing columns', () => {
    const unclosed = parseMasterDataCsv('name,sku\n"Broken,SKU-1');
    expect(unclosed.parseErrors).toHaveLength(1);
    expect(unclosed.parseErrors[0].code).toBe('UNCLOSED_QUOTE');

    const extra = parseMasterDataCsv('name,sku\nFlour,MF-1,EXTRA_VALUE');
    expect(extra.rows[0].hasExtraNonEmptyColumns).toBe(true);
    const batch = validateMasterDataBatch(extra.rawHeaders, extra.rows, 'products');
    expect(batch.hasErrors).toBe(true);
    expect(batch.invalidRows[0].errors[0]).toMatch(/extra values/i);
  });

  it('rejects opening_quantity/opening_cost headers and cell values on products', () => {
    const parsed = parseMasterDataCsv('name,opening_quantity,opening_cost\nFlour,10,5000');
    const batch = validateMasterDataBatch(parsed.rawHeaders, parsed.rows, 'products');
    expect(batch.hasErrors).toBe(true);
    expect(batch.fileErrors.some((e) => e.includes('opening_quantity'))).toBe(true);
    expect(batch.invalidRows[0].errors.some((e) => /opening stock/i.test(e))).toBe(true);
  });

  it('rejects unknown/legacy alias headers (selling_price, type, address) and duplicate headers', () => {
    const legacyContact = parseMasterDataCsv('name,type,address\nAcme,supplier,Plot 1');
    const cBatch = validateMasterDataBatch(legacyContact.rawHeaders, legacyContact.rows, 'contacts');
    expect(cBatch.missingHeaders).toContain('contact_type');
    expect(cBatch.fileErrors.some((e) => e.includes('type'))).toBe(true);
    expect(cBatch.validRows).toHaveLength(0);

    const dupHeader = parseMasterDataCsv('name,sku,SKU\nFlour,A,B');
    const pBatch = validateMasterDataBatch(dupHeader.rawHeaders, dupHeader.rows, 'products');
    expect(pBatch.fileErrors.some((e) => /duplicate column/i.test(e))).toBe(true);
  });

  it('rejects contact_type=employee and invalid emails, accepts customer/supplier/both', () => {
    const parsed = parseMasterDataCsv(
      'name,contact_type,email,credit_limit,credit_terms_days\n' +
        'Jane,employee,not-an-email,-5,abc\n' +
        'Acme,both,info@acme.com,1000.50,45',
    );
    const batch = validateMasterDataBatch(parsed.rawHeaders, parsed.rows, 'contacts');
    expect(batch.invalidRows).toHaveLength(1);
    expect(batch.invalidRows[0].errors.join(' ')).toMatch(/employee/i);
    expect(batch.invalidRows[0].errors.join(' ')).toMatch(/email/i);
    expect(batch.invalidRows[0].errors.join(' ')).toMatch(/credit_limit/i);
    expect(batch.invalidRows[0].errors.join(' ')).toMatch(/credit_terms_days/i);
    expect(batch.validRows).toHaveLength(1);
  });

  it('accepts account_type=income and dotted codes, rejects revenue, detects self/circular parents and CI duplicates', () => {
    const parsed = parseMasterDataCsv(
      'code,name,account_type,account_subtype,parent_code,opening_balance\n' +
        '4195.1,Advisory,income,revenue,4100,-250.50\n' +
        '4196,Bad Type,revenue,,4100,0\n' +
        '4197,Self Parent,income,,4197,0\n' +
        '4198,Cycle A,income,,4199,0\n' +
        '4199,Cycle B,income,,4198,0\n' +
        '4195.1,Dup Code,income,,4100,0',
    );
    const batch = validateMasterDataBatch(parsed.rawHeaders, parsed.rows, 'accounts', {
      existingKeys: new Set(['4100']),
    });
    expect(batch.validRows).toHaveLength(1);
    expect(batch.validRows[0].mapped.code).toBe('4195.1');
    expect(batch.validRows[0].mapped.normal_balance).toBe('credit');
    expect(batch.validRows[0].mapped.opening_balance).toBe('-250.50');

    expect(batch.invalidRows).toHaveLength(5);
    expect(batch.invalidRows.find((r) => r.rowNumber === 3)?.errors[0]).toMatch(/income/);
    expect(batch.invalidRows.find((r) => r.rowNumber === 4)?.errors[0]).toMatch(/itself/i);
    expect(batch.invalidRows.find((r) => r.rowNumber === 5)?.errors[0]).toMatch(/circular/i);
    expect(batch.invalidRows.find((r) => r.rowNumber === 6)?.errors[0]).toMatch(/circular/i);
    expect(batch.invalidRows.find((r) => r.rowNumber === 7)?.errors[0]).toMatch(/duplicate account code/i);
  });

  it('rejects duplicate product SKUs case-insensitively while allowing multiple blank SKUs', () => {
    const parsed = parseMasterDataCsv(
      'name,sku,sale_price,purchase_price\n' +
        'Item 1,,100,50\n' +
        'Item 2,,200,\n' +
        'Item 3,abc-1,100,50\n' +
        'Item 4, ABC-1 ,100,50',
    );
    const batch = validateMasterDataBatch(parsed.rawHeaders, parsed.rows, 'products');
    expect(batch.validRows).toHaveLength(3);
    expect(batch.validRows[0].mapped.sku).toBeNull();
    expect(batch.validRows[1].mapped.sku).toBeNull();
    expect(batch.validRows[1].mapped.purchase_price).toBe('0');
    expect(batch.invalidRows).toHaveLength(1);
    expect(batch.invalidRows[0].rowNumber).toBe(5);
  });

  it('enforces the 1,000-row batch cap', () => {
    const rows = Array.from({ length: MASTER_DATA_IMPORT_MAX_ROWS + 1 }, (_, i) => ({
      rowNumber: i + 2,
      data: { name: `Item ${i}` },
    }));
    const batch = validateMasterDataBatch(['name'], rows, 'products');
    expect(batch.hasErrors).toBe(true);
    expect(batch.fileErrors.some((e) => /at most 1,000/i.test(e))).toBe(true);
  });
});
