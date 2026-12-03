import { describe, expect, it } from 'vitest';
import { buildBillItems } from '@/services/healthcareService';

describe('DEF-09: buildBillItems must bill quantity_dispensed (not prescribed quantity) for prescriptions', () => {
  it('excludes un-dispensed prescriptions and bills only quantity_dispensed on partial dispenses', () => {
    const items = buildBillItems({
      consultationFee: 0,
      prescriptionItems: [
        // Prescribed 20, but 0 were dispensed (e.g. out of stock / patient declined)
        {
          medication_name: 'Amoxicillin 500mg',
          dosage: '500mg',
          quantity: 20,
          quantity_dispensed: 0,
          unit_price: 500,
        } as Parameters<typeof buildBillItems>[0]['prescriptionItems'][number],
        // Prescribed 10, only 4 dispensed
        {
          medication_name: 'Paracetamol 500mg',
          dosage: '500mg',
          quantity: 10,
          quantity_dispensed: 4,
          unit_price: 100,
        } as Parameters<typeof buildBillItems>[0]['prescriptionItems'][number],
      ],
    });

    const total = items.reduce((sum, item) => sum + item.total, 0);
    // FAILS against current code: bills prescribed rx.quantity (20*500 + 10*100 = 11,000) instead of 400
    expect(total).toBe(400);
  });
});
