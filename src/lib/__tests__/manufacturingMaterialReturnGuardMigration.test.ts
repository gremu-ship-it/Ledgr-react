import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const SQL = readFileSync(
  'supabase/migrations/20270202000000_guard_mfg_material_return_net_consumption.sql',
  'utf8',
);
const CODE_ONLY = SQL.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .split('\n')
  .map((line) => line.replace(/--.*$/, ''))
  .join('\n');

describe('MFG-001 material-return net-consumption migration', () => {
  it('replaces the existing RPC without changing its browser-facing signature', () => {
    expect(SQL).toContain('CREATE OR REPLACE FUNCTION public.manufacturing_wo_record_return(');
    expect(SQL).toContain('p_work_order_id uuid');
    expect(SQL).toContain('p_run_id        uuid');
    expect(SQL).toContain('p_component_id  uuid');
    expect(SQL).toContain('p_quantity      numeric');
    expect(SQL).toContain('p_to_location_id uuid');
    expect(SQL).toContain('p_notes         text');
    expect(SQL).toContain('REVOKE ALL ON FUNCTION public.manufacturing_wo_record_return');
    expect(SQL).toContain('GRANT EXECUTE ON FUNCTION public.manufacturing_wo_record_return');
  });

  it('locks the work order and exact component line before checking the net consumption', () => {
    const workOrderLock = CODE_ONLY.indexOf('WHERE id = p_work_order_id FOR UPDATE;');
    const componentLock = CODE_ONLY.indexOf('FROM public.manufacturing_work_order_lines');
    expect(workOrderLock).toBeGreaterThan(-1);
    expect(CODE_ONLY).toMatch(
      /FROM public\.manufacturing_work_order_lines\s+WHERE work_order_id = p_work_order_id\s+AND component_product_id = p_component_id\s+FOR UPDATE;/s,
    );
    expect(componentLock).toBeGreaterThan(workOrderLock);
    expect(CODE_ONLY).toContain('IF p_quantity > v_line.actual_quantity_consumed THEN');
    expect(CODE_ONLY).toContain("USING ERRCODE = '22023';");
  });

  it('subtracts only after the guard and never preserves the former silent clamp', () => {
    const guard = CODE_ONLY.indexOf('IF p_quantity > v_line.actual_quantity_consumed THEN');
    const update = CODE_ONLY.indexOf('SET actual_quantity_consumed = actual_quantity_consumed - p_quantity');
    expect(guard).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(guard);
    expect(CODE_ONLY).not.toContain('GREATEST(actual_quantity_consumed - p_quantity, 0)');
  });
});
