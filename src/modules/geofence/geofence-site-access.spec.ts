jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
import { GeofenceService } from './geofence.service';

describe('site-scoped staff presence', () => {
  const staff = [
    { id: 'at-b', presenceSiteId: 'b', defaultSiteId: 'a', authorizedSiteIds: ['a', 'b'] },
    { id: 'at-a', presenceSiteId: 'a', defaultSiteId: 'b' },
    { id: 'legacy-a', defaultSiteId: 'a' },
  ].map(user => ({ ...user, role: 'TECHNICIAN', isActive: true, presenceStatus: 'ON_SITE' }));
  function matches(row: any, query: any): boolean {
    return Object.entries(query).every(([key, value]: [string, any]) => key === '$or'
      ? value.some((part: any) => matches(row, part))
      : value?.$in ? value.$in.some((item: any) => row[key] === item || item === null && row[key] == null) : row[key] === value);
  }
  const users = { find: jest.fn((query: any) => ({ select: () => ({ lean: async () => staff.filter(row => matches(row, query)) }) })) };
  const service = new GeofenceService({} as never, users as never);
  it('does not expose a staff member currently at another site through their default or assignments', async () => {
    const result = await service.getSiteRoster('all', ['a']);
    expect(result.roster.map(row => row.technicianId).sort()).toEqual(['at-a', 'legacy-a']);
    expect(result.totalTracked).toBe(2);
    const single = await service.getSiteRoster('a');
    expect(single.roster.map(row => row.technicianId).sort()).toEqual(['at-a', 'legacy-a']);
  });
  it('limits summary totals and site names to the actual scoped presence', async () => {
    const result = await service.getSummary(['a']);
    expect(result.totalTracked).toBe(2);
    expect(Object.keys(result.sites)).toEqual(['a']);
    expect((await service.getSummary([])).totalTracked).toBe(0);
    expect((await service.getSummary()).totalTracked).toBe(3);
  });
});
