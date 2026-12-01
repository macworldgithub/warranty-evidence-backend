jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
import { SitesService } from './sites.service';

describe('Dandenong GWM brand authorization', () => {
  it('adds GWM to the affected rooftop without replacing existing brand authorizations', async () => {
    const model = { updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
    await new SitesService(model as never).ensureGwmBrandForDandenong();
    expect(model.updateMany).toHaveBeenCalledWith(
      { id: { $in: ['site_dandenong_2027', 'site_dandenong_gwm'] } },
      { $addToSet: { authorizedBrandIds: 'brand_gwm' } },
    );
  });
});


describe('site directory preservation', () => {
  it('seeds missing sites without deleting legacy sites or resetting assignments and brand lists', async () => {
    const model = { collection: { indexes: async () => [] }, updateOne: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() };
    await new SitesService(model as never).onModuleInit();
    expect(model.deleteMany).not.toHaveBeenCalled();
    expect(model.updateOne.mock.calls.length).toBeGreaterThan(0);
    for (const call of model.updateOne.mock.calls as any[]) {
      expect(call[1].$set).toBeUndefined();
      expect(call[1].$setOnInsert).toBeDefined();
    }
  });
});
