import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { BadRequestException, INestApplication, UnauthorizedException } from '@nestjs/common';
import request = require('supertest');
import { TDL_COLUMNS, parseTdlCsv, tdlKind } from './tdl-csv';
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('../auth/auth.module', () => ({ AuthModule: class {} }));
jest.mock('@nestjs/mongoose', () => ({ InjectConnection: () => () => undefined }));
import { AuthService, UserProfileDto } from '../auth/auth.service';
import { TdlController, TdlService } from './tdl.module';

const admin = { id: 'admin', name: 'Administrator', email: 'admin@example.test', defaultSiteId: '', role: 'ADMIN', authorizedSiteIds: [] } as UserProfileDto;
const tech = { id: 'tech', name: 'Technician', email: 'tech@example.test', defaultSiteId: '', role: 'TECHNICIAN', authorizedSiteIds: ['a'] } as UserProfileDto;
const clerk = { id: 'clerk', name: 'Clerk', email: 'clerk@example.test', defaultSiteId: '', role: 'CLERK', authorizedSiteIds: ['b'] } as UserProfileDto;
const encode = (values: string[]) => values.map(v => `"${v.replace(/"/g, '""')}"`).join(',');
const csv = (rows: string[][], kind: keyof typeof TDL_COLUMNS = 'history') => Buffer.from([encode([...TDL_COLUMNS[kind]]), ...rows.map(encode)].join('\r\n'));
const history = csv([
  ['Service Department KIA', 'SAME1', '001', 'Vehicle, one', 'Site A customer', '0400000001', '', 'Issuer A', '2026-11-30', '', ''],
  ['Service Department MG', 'SAME1', '001', 'Vehicle, one', 'Site B customer', '0400000002', '', 'Issuer B', '2026-10-30', '2026-10-31', ''],
  ['Used', 'UNKNOWN1', '002', 'Unknown allocation', 'Unmapped customer', '0400000003', '', 'Issuer C', '2026-11-01', '', ''],
]);
const mapping = { 'Service Department KIA': 'a', 'Service Department MG': 'b' };

describe('TDL CSV validation', () => {
  it('preserves quoted commas, escaped quotes, multiline cells, leading zeros and original rows', () => {
    const source = csv([['Kia', 'ABC123', '0001', 'Car, "special"\nEdition', '', '', '', '', '', '', '']]);
    expect(parseTdlCsv('history', source)[0].data).toMatchObject({ stock_number: '0001', vehicle_description: 'Car, "special"\nEdition' });
    expect(parseTdlCsv('history', Buffer.concat([Buffer.from('\uFEFF'), source]))).toEqual(parseTdlCsv('history', source));
    expect(parseTdlCsv('history', history)).toHaveLength(3);
  });
  it.each(['wrong-kind', '__proto__', 'constructor'])('rejects unknown dataset %s', value => {
    expect(() => tdlKind(value)).toThrow(BadRequestException);
  });
  it('rejects malformed quoting, mismatched columns and duplicate fleet vehicle keys', () => {
    expect(() => parseTdlCsv('history', Buffer.from('"unclosed'))).toThrow('unclosed');
    expect(() => parseTdlCsv('out', history)).toThrow('columns');
    expect(() => parseTdlCsv('history', Buffer.from([...TDL_COLUMNS.history].join(',') + '\nwrong,columns'))).toThrow('fields');
    const row = ['ABC123', '0001', 'Kia', 'Kia|MG', 'Vehicle', '2', '', '', '0', 'True', 'True'];
    expect(() => parseTdlCsv('fleet', csv([row, row], 'fleet'))).toThrow('duplicate');
  });
});

describe('TDL site authorization through HTTP', () => {
  let app: INestApplication, service: TdlService;
  const snapshots = new Map<string, any>();
  const profiles: Record<string, UserProfileDto> = { admin, tech, clerk };
  const sites = [{ id: 'a', name: 'Dandenong Kia' }, { id: 'b', name: 'Dandenong MG' }];
  beforeAll(async () => {
    service = new TdlService({ collection: (name: string) => name === 'sites' ? { find: () => ({ toArray: async () => sites }) } : {
      findOne: async (q: any) => snapshots.get(q.kind),
      updateOne: async (q: any, u: any) => snapshots.set(q._id, structuredClone(u.$set)),
    } } as never);
    const module = await Test.createTestingModule({ controllers: [TdlController], providers: [
      { provide: TdlService, useValue: service },
      { provide: AuthService, useValue: { resolveUserFromAuthorization: async (token: string) => {
        const profile = profiles[token?.replace('Bearer ', '')];
        if (!profile) throw new UnauthorizedException(); return profile;
      } } },
    ] }).compile();
    app = module.createNestApplication(); await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(async () => {
    snapshots.clear(); tech.authorizedSiteIds = ['a']; tech.defaultSiteId = '';
    await service.import('history', history, mapping, '2026-12-01', admin);
  });
  const get = (path: string, role = 'admin') => request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${role}`);

  it('gives admins all source records, including unmapped departments, without counting sales test drives', async () => {
    const res = await get('/tdl/history').expect(200).expect('Cache-Control', 'private, no-store');
    expect(res.body).toMatchObject({ total: 3, sourceTotal: 3, unmapped: 1, sourceAsOf: '2026-12-01' });
    expect(res.body.items).toHaveLength(3);
  });
  it.each(['tech', 'clerk'])('scopes %s records, search and totals before pagination', async role => {
    const expected = role === 'tech' ? 'Site A customer' : 'Site B customer';
    const res = await get('/tdl/history?siteId=all', role).expect(200);
    expect(res.body.total).toBe(1); expect(res.body.items[0].data.customer_name).toBe(expected);
    expect(res.body).not.toHaveProperty('sourceTotal'); expect(res.body).not.toHaveProperty('unmapped');
    expect((await get('/tdl/history?q=Unmapped', role)).body.total).toBe(0);
    expect((await get('/tdl/history?q=' + encodeURIComponent(role === 'tech' ? 'Site B' : 'Site A'), role)).body.total).toBe(0);
  });
  it('blocks site ID tampering and direct access to another site or unmapped rows of a shared vehicle', async () => {
    await get('/tdl/history?siteId=b', 'tech').expect(403);
    const all = (await get('/tdl/history')).body.items;
    await get('/tdl/history/' + all[1].id, 'tech').expect(404);
    await get('/tdl/history/' + all[2].id, 'tech').expect(404);
    await get('/tdl/history/' + all[0].id, 'tech').expect(200);
  });
  it('supports multiple sites and applies revocation immediately despite a stale default', async () => {
    tech.authorizedSiteIds = ['a', 'b']; tech.defaultSiteId = 'a';
    expect((await get('/tdl/history', 'tech')).body.total).toBe(2);
    tech.authorizedSiteIds = ['b'];
    const res = await get('/tdl/history', 'tech');
    expect(res.body.items.map((r: any) => r.siteId)).toEqual(['b']);
    tech.authorizedSiteIds = []; tech.defaultSiteId = '';
    expect((await get('/tdl/history', 'tech')).body.total).toBe(0);
  });
  it('paginates the authorized result rather than filtering a page of global records', async () => {
    const source = csv(Array.from({ length: 60 }, (_, i) => [i % 2 ? 'Service Department MG' : 'Service Department KIA', `ABC${i}`, `${i}`, 'Vehicle', `Fixture ${i}`, '', '', '', '', '', '']));
    await service.import('history', source, mapping, '2026-12-01', admin);
    const res = await get('/tdl/history?page=2', 'tech').expect(200);
    expect(res.body).toMatchObject({ page: 2, pages: 2, total: 30 });
    expect(res.body.items).toHaveLength(5);
    expect(res.body.items.every((row: any) => row.siteId === 'a')).toBe(true);
  });
  it('treats inherited object property names as unmapped departments', async () => {
    const source = csv([['constructor', 'ABC123', '0001', 'Vehicle', '', '', '', '', '', '', '']]);
    await service.import('history', source, {}, '2026-12-01', admin);
    expect((await get('/tdl/history')).body).toMatchObject({ total: 1, unmapped: 1 });
    expect((await get('/tdl/history', 'tech')).body.total).toBe(0);
  });
  it('rejects anonymous requests and prevents both non-admin roles importing or previewing files', async () => {
    await request(app.getHttpServer()).get('/tdl/history').expect(401);
    for (const role of ['tech', 'clerk']) for (const action of ['preview', 'import']) {
      await request(app.getHttpServer()).post(`/tdl/history/${action}`).set('Authorization', `Bearer ${role}`)
        .field('mapping', JSON.stringify(mapping)).field('sourceAsOf', '2026-12-01').attach('file', history, 'history.csv').expect(403);
    }
  });
  it('previews counts and safe exact-site suggestions without exposing customer records', async () => {
    const res = await request(app.getHttpServer()).post('/tdl/history/preview').set('Authorization', 'Bearer admin').attach('file', history, 'history.csv').expect(201);
    expect(res.body).toMatchObject({ count: 3, departments: [
      { name: 'Service Department KIA', siteId: 'a' }, { name: 'Service Department MG', siteId: 'b' }, { name: 'Used', siteId: '' },
    ] });
    expect(JSON.stringify(res.body)).not.toContain('Site A customer');
  });
  it('imports atomically and idempotently, preserving independent snapshot counts', async () => {
    for (let i = 0; i < 2; i++) await request(app.getHttpServer()).post('/tdl/history/import').set('Authorization', 'Bearer admin')
      .field('mapping', JSON.stringify(mapping)).field('sourceAsOf', '2026-12-01').attach('file', history, 'history.csv').expect(201);
    expect((await get('/tdl/history')).body.total).toBe(3);
    expect(snapshots.size).toBe(1);
    await expect(service.import('history', history, { ...mapping, Used: 'nonexistent' }, '2026-12-01', admin)).rejects.toThrow('unknown');
    await expect(service.import('history', history, mapping, '2026-02-30', admin)).rejects.toThrow('date');
    expect((await get('/tdl/history')).body.total).toBe(3);
  });
  it('scopes fleet by latest allocation, never by all historical departments, including search', async () => {
    const source = csv([['ABC123', '0001', 'Service Department MG', 'Service Department KIA|Service Department MG', 'Shared vehicle', '98765', '2024-05-01', '2026-12-01', '0', 'False', 'True']], 'fleet');
    await service.import('fleet', source, { 'Service Department MG': 'b' }, '2026-12-01', admin);
    expect((await get('/tdl/fleet', 'tech')).body.total).toBe(0);
    const mine = (await get('/tdl/fleet', 'clerk')).body;
    expect(mine.total).toBe(1); expect(mine.items[0].data).not.toHaveProperty('all_departments_used');
    expect((await get('/tdl/fleet?q=98765', 'clerk')).body.total).toBe(0);
    expect((await get('/tdl/fleet?q=98765')).body.total).toBe(1);
  });
});
