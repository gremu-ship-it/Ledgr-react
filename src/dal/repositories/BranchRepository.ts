import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Row, InsertDto, UpdateDto } from '../types/database';
import { BaseRepository } from './BaseRepository';
import { toRepositoryError, ValidationError } from '../errors/RepositoryError';

export class BranchRepository extends BaseRepository<'branches'> {
  constructor(client: SupabaseClient<Database>) {
    super(client, 'branches');
  }

  async findByBusiness(businessId: string): Promise<Row<'branches'>[]> {
    const { data, error } = await this.client
      .from('branches')
      .select('*')
      .eq('business_id', businessId)
      .is('deleted_at', null)
      .order('name', { ascending: true });
    if (error) throw toRepositoryError('branches', error);
    return data ?? [];
  }

  async findActive(businessId: string): Promise<Row<'branches'>[]> {
    const { data, error } = await this.client
      .from('branches')
      .select('*')
      .eq('business_id', businessId)
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('name', { ascending: true });
    if (error) throw toRepositoryError('branches', error);
    return data ?? [];
  }

  async findLocations(businessId: string): Promise<Row<'inventory_locations'>[]> {
    const { data, error } = await this.client
      .from('inventory_locations')
      .select('*')
      .eq('business_id', businessId)
      .eq('is_active', true)
      .order('name', { ascending: true });
    if (error) throw toRepositoryError('inventory_locations', error);
    return data ?? [];
  }

  async findLocationByBranch(branchId: string): Promise<Row<'inventory_locations'> | null> {
    const { data, error } = await this.client
      .from('inventory_locations')
      .select('*')
      .eq('branch_id', branchId)
      .maybeSingle();
    if (error) throw toRepositoryError('inventory_locations', error);
    return data ?? null;
  }

  private async assertHealthcareSingleSiteLimit(businessId: string): Promise<void> {
    const { data: biz, error: bizError } = await this.client
      .from('businesses')
      .select('operating_models')
      .eq('id', businessId)
      .maybeSingle();
    if (bizError) throw toRepositoryError('businesses', bizError);

    const operatingModels = (biz as { operating_models?: string[] | null } | null)?.operating_models;
    if (!Array.isArray(operatingModels) || !operatingModels.includes('HEALTHCARE')) {
      return;
    }

    const { data: existing, error: branchError } = await this.client
      .from('branches')
      .select('id')
      .eq('business_id', businessId)
      .is('deleted_at', null);
    if (branchError) throw toRepositoryError('branches', branchError);

    if ((existing ?? []).length >= 1) {
      throw new ValidationError(
        'branches',
        'Multi-site clinics are not yet supported for Healthcare businesses (DEF-03). Creating an additional branch is disabled until multi-site clinical isolation is enabled.',
        undefined,
        { includeResource: false },
      );
    }
  }

  async createWithLocation(
    branch: InsertDto<'branches'>,
  ): Promise<{ branch: Row<'branches'>; location: Row<'inventory_locations'> }> {
    await this.assertHealthcareSingleSiteLimit(branch.business_id);
    const createdBranch = await this.create(branch as never);

    const { data: location, error: locError } = await this.client
      .from('inventory_locations')
      .insert({
        business_id: createdBranch.business_id,
        branch_id: createdBranch.id,
        name: createdBranch.name,
        code: createdBranch.code ?? createdBranch.name.slice(0, 6).toUpperCase(),
        is_default: false,
        is_active: true,
      } as never)
      .select('*')
      .single();

    if (locError) {
      await this.client.from('branches').delete().eq('id', createdBranch.id);
      throw toRepositoryError('inventory_locations', locError);
    }

    return { branch: createdBranch, location };
  }

  async createBranch(dto: InsertDto<'branches'>): Promise<Row<'branches'>> {
    await this.assertHealthcareSingleSiteLimit(dto.business_id);
    return this.create(dto as never);
  }

  /**
   * Update a branch, keeping its mirrored inventory location name and code in
   * sync. Each field is guarded independently against the old branch value so
   * custom site/store names and codes are never overwritten.
   */
  async updateBranch(id: string, dto: UpdateDto<'branches'>): Promise<Row<'branches'>> {
    let previous: Pick<Row<'branches'>, 'name' | 'code' | 'business_id'> | null = null;
    if (dto.name !== undefined || dto.code !== undefined) {
      const { data: current, error } = await this.client
        .from('branches')
        .select('name, code, business_id')
        .eq('id', id)
        .maybeSingle();
      if (error) throw toRepositoryError('branches', error);
      previous = current;
    }

    const updated = await this.update(id, dto as never);

    if (previous && (dto.name !== undefined || dto.code !== undefined)) {
      const previousMirrorCode = previous.code ?? previous.name.slice(0, 6).toUpperCase();
      const updatedMirrorCode = updated.code ?? updated.name.slice(0, 6).toUpperCase();

      if (dto.name !== undefined && previous.name !== dto.name) {
        const { error } = await this.client
          .from('inventory_locations')
          .update({ name: dto.name } as never)
          .eq('business_id', previous.business_id)
          .eq('branch_id', id)
          .eq('name', previous.name);
        if (error) throw toRepositoryError('inventory_locations', error);
      }

      if ((dto.name !== undefined || dto.code !== undefined) && previousMirrorCode !== updatedMirrorCode) {
        const { error } = await this.client
          .from('inventory_locations')
          .update({ code: updatedMirrorCode } as never)
          .eq('business_id', previous.business_id)
          .eq('branch_id', id)
          .eq('code', previousMirrorCode);
        if (error) throw toRepositoryError('inventory_locations', error);
      }
    }

    return updated;
  }

  async deactivateBranch(id: string): Promise<void> {
    await this.update(id, {
      is_active: false,
      deleted_at: new Date().toISOString(),
    } as never);

    await this.client
      .from('inventory_locations')
      .update({ is_active: false } as never)
      .eq('branch_id', id);
  }

  override async softDelete(id: string): Promise<Row<'branches'>> {
    return this.update(id, {
      deleted_at: new Date().toISOString(),
      is_active: false,
    } as never);
  }
}