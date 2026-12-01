jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
import { BadRequestException, ConflictException } from '@nestjs/common';
import { HoistsService } from './hoists.service';

describe('numbered workshop hoists', () => {
  function setup() {
    const model = {
      updateOne: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}),
      findOneAndUpdate: jest.fn(() => ({ lean: async () => null as any })),
    };
    const inspections = { updateMany: jest.fn().mockResolvedValue({}) };
    return { model, inspections, service: new HoistsService(model as never, inspections as never) };
  }
  const seeded = (model: any) => (model.updateOne.mock.calls.filter((call: any[]) => call[2]?.upsert) as any[][])
    .map(call => ({ ...call[1].$setOnInsert, ...call[1].$set }));
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

  it('synchronizes exactly Hoist 1-11 in each South Morang workshop', async () => {
    const { model, service } = setup();
    await service.seedDefaultHoists();
    const seeds = model.updateOne.mock.calls.filter((call: any[]) => call[2]?.upsert) as any[][];
    for (const facility of ['hyundai_chery', 'byd_kia']) {
      const hoists = seeds.filter(call => call[1].$setOnInsert.facility === facility);
      expect(hoists.map(call => call[1].$setOnInsert.hoistNumber)).toEqual(numbers(11));
      expect(hoists.map(call => call[1].$set.name)).toEqual(numbers(11).map(n => `Hoist ${n}`));
    }
  });
  it('seeds every site workshop with the hoist count the site supplied', async () => {
    const { model, service } = setup();
    await service.seedDefaultHoists();
    const hoists = seeded(model);
    const southland = hoists.filter(hoist => hoist.facility === 'southland');
    expect(southland).toHaveLength(30);
    expect(southland.filter(hoist => hoist.facilityName === 'Main Workshop')).toHaveLength(22);
    expect(southland.filter(hoist => hoist.facilityName === 'Holding Yard')).toHaveLength(3);
    expect(southland.filter(hoist => hoist.facilityName === 'Used Car Reco')).toHaveLength(5);
    const expected: [string, number, string][] = [
      ['dandenong_gwm', 11, 'site_dandenong_gwm'], ['cranbourne_hyundai', 16, 'site_cranbourne_hyundai'],
      ['cranbourne_multi', 12, 'site_cranbourne_kia'], ['dandenong_nissan', 11, 'site_dandenong_nissan'],
      ['frankston_chery', 3, 'site_chery_frankston'],
    ];
    for (const [facility, count, siteId] of expected) {
      const workshop = hoists.filter(hoist => hoist.facility === facility);
      expect(workshop.map(hoist => hoist.hoistNumber)).toEqual(numbers(count));
      expect(workshop.every(hoist => hoist.siteId === siteId)).toBe(true);
    }
    // Dandenong Nissan and Dandenong GWM are separate workshops.
    expect(hoists.filter(h => h.facility === 'dandenong_nissan').every(h => h.siteIds.join() === 'site_dandenong_nissan')).toBe(true);
    expect(new Set(hoists.map(hoist => hoist.id)).size).toBe(hoists.length);
    expect(hoists).toHaveLength(22 + 30 + 11 + 16 + 12 + 11 + 3);
  });
  it('shares the Southland and Cranbourne multi-brand workshops with every rooftop on site', async () => {
    const { model, inspections, service } = setup();
    await service.seedDefaultHoists();
    const hoists = seeded(model);
    expect(hoists.filter(h => h.facility === 'southland').every(h => h.siteIds.join() === HoistsService.southlandSiteIds.join())).toBe(true);
    expect(hoists.filter(h => h.facility === 'cranbourne_multi').every(h => h.siteIds.join() === 'site_cranbourne_kia,site_cranbourne_mg,site_cranbourne_geely')).toBe(true);
    // Existing inspection history becomes visible to the sharing sites too.
    expect(inspections.updateMany).toHaveBeenCalledWith({ hoistId: { $in: expect.arrayContaining(['hoist_sl_mw_01', 'hoist_sl_ur_05']) } }, { $set: { siteIds: HoistsService.southlandSiteIds } });
    expect(inspections.updateMany).toHaveBeenCalledWith({ hoistId: { $in: expect.arrayContaining(['hoist_cranbourne_multi_12']) } }, { $set: { siteIds: ['site_cranbourne_kia', 'site_cranbourne_mg', 'site_cranbourne_geely'] } });
  });
  it('never stores or keeps placeholder hoist details', async () => {
    const { model, service } = setup();
    await service.seedDefaultHoists();
    const hoists = seeded(model).filter(h => !['hyundai_chery', 'byd_kia'].includes(h.facility));
    expect(hoists.every(h => h.brand === '' && h.type === '' && h.capacityKg === null)).toBe(true);
    expect(model.updateMany).toHaveBeenCalledWith({ brand: 'Unrecorded' }, { $set: { brand: '' } });
    expect(model.updateMany).toHaveBeenCalledWith({ type: 'Unrecorded' }, { $set: { type: '' } });
  });
  it('lists workshops past 11 bays and scopes them to owning or sharing sites', async () => {
    const find = jest.fn(() => ({ sort: () => ({ lean: async () => [] }) }));
    const service = new HoistsService({ find } as never, {} as never);
    await service.findAll('cranbourne_hyundai', undefined, ['site_cranbourne_mg']);
    expect(find).toHaveBeenCalledWith({
      isActive: true, hoistNumber: { $gte: 1 }, facility: 'cranbourne_hyundai',
      $or: [{ siteId: { $in: ['site_cranbourne_mg'] } }, { siteIds: { $in: ['site_cranbourne_mg'] } }],
    });
  });
  it('renames existing records without resetting safety status or deleting audit history', async () => {
    const { model, service } = setup();
    await service.seedDefaultHoists();
    expect(model.updateOne).toHaveBeenCalledWith({ id: 'hoist_sm_hc_01' }, {
      $set: { name: 'Hoist 1', siteIds: ['site_south_morang_hyundai'] }, $setOnInsert: expect.objectContaining({ status: 'OPERATIONAL', hoistNumber: 1 }),
    }, { upsert: true });
    expect(model.updateOne).toHaveBeenCalledWith({ id: 'hoist_sm_bk_12' }, { $set: { isActive: false } });
  });
  it('resynchronizes an already populated inventory', async () => {
    const { model, service } = setup();
    await service.seedDefaultHoists(); await service.seedDefaultHoists();
    // 105 hoists + retiring the old twelfth bay, on each start.
    expect(model.updateOne).toHaveBeenCalledTimes(2 * 106);
  });
  it('requires a vehicle or job reference', async () => {
    const { model, service } = setup();
    await expect(service.assign('hoist', { jobNumber: ' ', vehicleRego: '' }, 'staff')).rejects.toBeInstanceOf(BadRequestException);
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });
  it('atomically assigns only a vacant operational hoist and normalizes registration', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue({ lean: async () => ({ id: 'hoist' }) });
    await service.assign('hoist', { jobNumber: ' RO123 ', vehicleRego: ' abc123 ' }, 'staff');
    expect(model.findOneAndUpdate).toHaveBeenCalledWith({
      id: 'hoist', isActive: true, status: 'OPERATIONAL', hoistNumber: { $gte: 1 },
      lockoutTagoutActive: { $ne: true }, assignment: null,
    }, { $set: { assignment: expect.objectContaining({ jobNumber: 'RO123', vehicleRego: 'ABC123', assignedBy: 'staff' }) } }, { returnDocument: 'after' });
  });
  it('rejects occupied or unavailable hoists without overwriting the assignment', async () => {
    const { service } = setup();
    await expect(service.assign('hoist', { vehicleRego: 'ABC123' }, 'staff')).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not release a different assignment after a stale screen action', async () => {
    const { model, service } = setup();
    await expect(service.release('hoist', 'old-assignment')).rejects.toBeInstanceOf(ConflictException);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith({ id: 'hoist', 'assignment.id': 'old-assignment' }, { $unset: { assignment: '' } }, { returnDocument: 'after' });
  });
  it('does not persist forged site, assignment or identity fields when configuring a hoist', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue({ lean: async () => ({ id: 'hoist' }) });
    await service.updateHoist('hoist', { name: 'Updated', siteId: 'foreign', assignment: { id: 'forged' }, id: 'other' } as any);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith({ id: 'hoist' }, { $set: { name: 'Updated' } }, { returnDocument: 'after' });
  });

});
