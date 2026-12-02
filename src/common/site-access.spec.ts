jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, InjectConnection: () => () => undefined,
  Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
jest.mock('./storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../modules/voice-to-tech/voice-to-tech.service', () => ({ VoiceToTechService: class {} }));
jest.mock('../modules/submission-pack/submission-pack.service', () => ({ SubmissionPackService: class {} }));
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request = require('supertest');
import { AuthService } from '../modules/auth/auth.service';
import { SitesController } from '../modules/sites/sites.controller';
import { SitesService } from '../modules/sites/sites.service';
import { HoistsController } from '../modules/hoists/hoists.controller';
import { HoistsService } from '../modules/hoists/hoists.service';
import { WarrantyCasesController } from '../modules/warranty-cases/warranty-cases.controller';
import { WarrantyCasesService } from '../modules/warranty-cases/warranty-cases.service';
import { EvidenceAiService } from '../modules/evidence-ai/evidence-ai.service';
import { DashboardController } from '../modules/dashboard/dashboard.controller';
import { DashboardService } from '../modules/dashboard/dashboard.service';
import { SubmissionPackController } from '../modules/submission-pack/submission-pack.controller';
import { SubmissionPackService } from '../modules/submission-pack/submission-pack.service';
import { assignedSiteIds, assertSiteAccess, siteScope } from './site-access';

function matches(record: any, filter: any): boolean {
  return Object.entries(filter).every(([key, value]: [string, any]) => {
    if (key === '$or') return value.some((item: any) => matches(record, item));
    if (key === '$and') return value.every((item: any) => matches(record, item));
    if (value && typeof value === 'object') {
      if ('$in' in value) return Array.isArray(record[key]) ? record[key].some((item: any) => value.$in.includes(item)) : value.$in.includes(record[key]);
      if ('$ne' in value) return record[key] !== value.$ne;
      if ('$gte' in value || '$lte' in value) return record[key] >= (value.$gte ?? -Infinity) && record[key] <= (value.$lte ?? Infinity);
      if ('$regex' in value) return new RegExp(value.$regex, value.$options).test(record[key] || '');
    }
    return record[key] === value;
  });
}
function model(rows: any[]) {
  const query = (data: any) => ({
    sort() { return this; }, skip() { return this; }, limit() { return this; },
    lean: async () => structuredClone(data),
  });
  return {
    find: jest.fn((filter = {}) => query(rows.filter(row => matches(row, filter)))),
    findOne: jest.fn((filter: any) => query(rows.find(row => matches(row, filter)) || null)),
    countDocuments: jest.fn(async (filter: any) => rows.filter(row => matches(row, filter)).length),
    updateOne: jest.fn(), updateMany: jest.fn(),
  };
}

describe('site authorization over HTTP with signed sessions', () => {
  let app: INestApplication;
  let users: any[];
  let auth: AuthService;
  let cases: WarrantyCasesService;
  let hoists: HoistsService;
  const tokens: Record<string, string> = {};
  const dashboard = { getKpis: jest.fn(async (sites: string[]) => ({ sites })), getFlagReasonStats: jest.fn(async () => []), getSitePerformance: jest.fn(async () => ({})) };
  const packs = { generateSubmissionPack: jest.fn(async () => ({})), streamZipPack: jest.fn(), getPdfSummaryBuffer: jest.fn() };
  const siteA = 'site_chery_southland';
  const siteB = 'site_southland_kia';
  beforeAll(async () => {
    users = ['TECHNICIAN', 'CLERK', 'ADMIN'].map(role => ({
      id: role, name: role, email: `${role}@example.test`, username: role.toLowerCase(),
      role, authorizedSiteIds: [siteA], defaultSiteId: siteA, isActive: true, passwordHash: 'test-password',
    }));
    users.push({ ...users[0], id: 'NONE', email: 'none@example.test', username: 'none', authorizedSiteIds: [], defaultSiteId: siteA });
    const userModel = model(users);
    const siteModel = model([{ id: siteA, name: 'Site A', isActive: true }, { id: siteB, name: 'Site B', isActive: true }]);
    auth = new AuthService(userModel as never, {} as never, siteModel as never, {} as never);
    auth.onModuleInit = async () => undefined;
    const sites = new SitesService(siteModel as never); sites.onModuleInit = async () => undefined;
    const hoistModel = model([
      ...[siteA, siteB].map((siteId, index) => ({ id: `hoist-${index}`, siteId, siteIds: [siteId], facility: 'southland', hoistNumber: index + 1, isActive: true, status: 'OPERATIONAL' })),
      // A shared workshop owned by site B but also used by site A.
      { id: 'hoist-shared', siteId: siteB, siteIds: [siteB, siteA], facility: 'cranbourne_multi', hoistNumber: 12, isActive: true, status: 'OPERATIONAL' },
    ]);
    const inspectionModel = model([
      ...[siteA, siteB].map((siteId, index) => ({ id: `inspection-${index}`, siteId, siteIds: [siteId], hoistId: `hoist-${index}`, facility: 'southland' })),
      { id: 'inspection-shared', siteId: siteB, siteIds: [siteB, siteA], hoistId: 'hoist-shared', facility: 'cranbourne_multi' },
    ]);
    hoists = new HoistsService(hoistModel as never, inspectionModel as never); hoists.onModuleInit = async () => undefined;
    jest.spyOn(hoists, 'submitInspection').mockImplementation(async dto => dto as never);
    jest.spyOn(hoists, 'assign').mockResolvedValue({} as never);
    jest.spyOn(hoists, 'release').mockResolvedValue({} as never);
    jest.spyOn(hoists, 'updateHoist').mockResolvedValue({} as never);
    // Even the current technician's own case in a different site is forbidden.
    const caseModel = model([siteA, siteB].map((siteId, index) => ({ id: `case-${index}`, siteId, technicianId: 'TECHNICIAN', technicianName: 'TECHNICIAN', concernTitle: 'Hydraulic leak' })));
    cases = new WarrantyCasesService(caseModel as never, userModel as never, {} as never, {} as never, {} as never, sites, {} as never);
    cases.onModuleInit = async () => undefined;
    for (const method of ['create', 'update', 'addEvidence', 'submitFromWorkshop', 'flagCase', 'markSubmitted', 'addClerkNote', 'addVoiceNote', 'evidenceRequirements'] as const) jest.spyOn(cases, method).mockResolvedValue({} as never);
    const module = await Test.createTestingModule({
      controllers: [SitesController, HoistsController, WarrantyCasesController, DashboardController, SubmissionPackController],
      providers: [
        { provide: AuthService, useValue: auth }, { provide: SitesService, useValue: sites },
        { provide: HoistsService, useValue: hoists }, { provide: WarrantyCasesService, useValue: cases },
        { provide: EvidenceAiService, useValue: {} }, { provide: DashboardService, useValue: dashboard },
        { provide: SubmissionPackService, useValue: packs },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    for (const user of users) tokens[user.id] = (await auth.login({ email: user.username, password: 'test-password' })).accessToken;
  });
  afterAll(async () => { await app?.close(); });
  const get = (url: string, role = 'TECHNICIAN') => request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${tokens[role]}`);
  it.each(['TECHNICIAN', 'CLERK'])('%s lists only its assigned sites, hoists, cases, inspection logs and totals', async role => {
    expect((await get('/sites', role).expect(200)).body.map((x: any) => x.id)).toEqual([siteA]);
    expect((await get('/hoists?facility=southland', role).expect(200)).body.map((x: any) => x.id)).toEqual(['hoist-0']);
    // Shared workshops are visible to every sharing site, including bays numbered past 11.
    expect((await get('/hoists', role).expect(200)).body.map((x: any) => x.id)).toEqual(['hoist-0', 'hoist-shared']);
    expect((await get('/hoists/summary', role).expect(200)).body.totalHoists).toBe(2);
    expect((await get('/hoists/inspections', role).expect(200)).body.map((x: any) => x.id)).toEqual(['inspection-0', 'inspection-shared']);
    await get('/hoists/hoist-shared', role).expect(200);
    await get('/hoists/inspections?hoistId=hoist-shared', role).expect(200);
    const result = await get('/warranty-cases?search=leak&siteId=all', role).expect(200);
    expect(result.body.data.map((x: any) => x.id)).toEqual(['case-0']); expect(result.body.meta.total).toBe(1);
    expect((await get('/dashboard/kpis', role).expect(200)).body.sites).toEqual([siteA]);
  });
  it.each(['TECHNICIAN', 'CLERK'])('%s cannot bypass scope with foreign IDs, filters, forged role headers or exports', async role => {
    for (const url of [`/sites/${siteB}`, `/sites/${siteB}/brands`, `/hoists/hoist-1`, `/hoists?siteId=${siteB}`, `/hoists/summary?siteId=${siteB}`, `/hoists/inspections?hoistId=hoist-1`, `/hoists/inspections?siteId=${siteB}`, '/warranty-cases/case-1', '/warranty-cases/case-1/evidence-requirements', `/warranty-cases?siteId=${siteB}`, `/dashboard/kpis?siteId=${siteB}`, `/dashboard/flag-reasons?siteId=${siteB}`, `/dashboard/sites-performance?siteId=${siteB}`, '/submission-pack/case-1', '/submission-pack/case-1/download-pdf', '/submission-pack/case-1/download-zip']) {
      await get(url, role).set('x-user-role', 'ADMIN').set('x-user-id', 'ADMIN').expect(403);
    }
  });
  it.each(['TECHNICIAN', 'CLERK'])('%s cannot mutate foreign cases or hoists, or move a case to an unauthorized site', async role => {
    const routes: [string, string, any][] = [
      ['post', '/warranty-cases', { make: 'Honda', model: 'Accord', year: 2003, technicianId: 'TECHNICIAN', technicianName: 'TECHNICIAN', partReplaced: false, noiseFault: false, diagnosticsAvailable: false, siteId: siteB, brandId: 'brand_chery', roNumber: '123', vin: '1HGCM82633A004352', odometer: 1, concernTitle: 'Leak', powertrain: 'ICE', repairStage: 'Pre-repair only', faultCategory: 'General / other (Tier 1 only)' }],
      ['patch', '/warranty-cases/case-1', { concernTitle: 'Edited' }], ['patch', '/warranty-cases/case-0', { siteId: siteB }],
      ['post', '/warranty-cases/case-1/evidence', { ruleKey: 'vin_photo', name: 'VIN', mediaType: 'image', storageUrl: '/uploads/test.jpg' }], ['post', '/warranty-cases/case-1/voice-notes', {}],
      ['post', '/warranty-cases/case-1/submit-from-workshop', {}], ['post', '/warranty-cases/case-1/clerk-note', { note: 'Edit' }],
      ['post', '/warranty-cases/case-1/flag', { evidenceRuleKey: 'vin_photo', reasonCode: 'OTHER', instruction: 'Retake', flaggedBy: 'Clerk' }], ['post', '/warranty-cases/case-1/mark-submitted', { claimNumber: 'OEM1' }],
      ['post', '/hoists/hoist-1/assign', { jobNumber: 'RO1' }], ['post', '/hoists/hoist-1/release', { assignmentId: 'assignment' }],
      ['post', '/hoists/inspect', { hoistId: 'hoist-1', inspectorId: 'ADMIN' }], ['patch', '/hoists/hoist-1', { siteId: siteA }],
    ];
    for (const [method, url, body] of routes) await (request(app.getHttpServer()) as any)[method](url).set('Authorization', `Bearer ${tokens[role]}`).send(body).expect(403);
    expect(hoists.assign).not.toHaveBeenCalled(); expect(hoists.submitInspection).not.toHaveBeenCalled(); expect(cases.create).not.toHaveBeenCalled();
  });
  it('uses the authenticated inspector rather than forged identity fields', async () => {
    const result = await request(app.getHttpServer()).post('/hoists/inspect').set('Authorization', `Bearer ${tokens.TECHNICIAN}`).send({ hoistId: 'hoist-0', inspectorId: 'ADMIN', inspectorName: 'Forged', inspectorRole: 'ADMIN' }).expect(201);
    expect(result.body).toMatchObject({ inspectorId: 'TECHNICIAN', inspectorRole: 'TECHNICIAN', inspectorName: 'TECHNICIAN' });
  });
  it('supports multiple assigned sites and enforces revocation immediately on an existing token', async () => {
    const user = users.find(x => x.id === 'CLERK');
    user.authorizedSiteIds = [siteA, siteB];
    expect((await get('/sites', 'CLERK').expect(200)).body).toHaveLength(2);
    await get('/warranty-cases/case-1', 'CLERK').expect(200);
    user.authorizedSiteIds = [siteB]; // stale defaultSiteId is not an additional grant
    await get('/warranty-cases/case-0', 'CLERK').expect(403);
    expect((await get('/hoists', 'CLERK').expect(200)).body.map((x: any) => x.id)).toEqual(['hoist-1', 'hoist-shared']);
    user.authorizedSiteIds = [siteA];
  });
  it('denies all sites to unassigned users and requires authentication', async () => {
    expect((await get('/sites', 'NONE').expect(200)).body).toEqual([]);
    for (const url of ['/sites', '/hoists', '/hoists/summary', '/hoists/inspections', '/warranty-cases', '/dashboard/kpis']) await request(app.getHttpServer()).get(url).set('x-user-role', 'ADMIN').expect(401);
    expect((await get('/hoists', 'NONE').expect(200)).body).toEqual([]);
    expect((await get('/warranty-cases', 'NONE').expect(200)).body.data).toEqual([]);
    await get('/sites/' + siteA, 'NONE').expect(403);
  });
  it('retains group-wide administrator access and restricts site configuration to admins', async () => {
    expect((await get('/sites', 'ADMIN').expect(200)).body).toHaveLength(2);
    expect((await get('/hoists', 'ADMIN').expect(200)).body).toHaveLength(3);
    expect((await get('/warranty-cases', 'ADMIN').expect(200)).body.meta.total).toBe(2);
    await get('/submission-pack/case-1', 'ADMIN').expect(200);
    await request(app.getHttpServer()).patch('/sites/' + siteA).send({ name: 'Hacked' }).expect(401);
    await request(app.getHttpServer()).patch('/sites/' + siteA).set('Authorization', `Bearer ${tokens.CLERK}`).send({ name: 'Hacked' }).expect(401);
  });
});

describe('site assignment compatibility', () => {
  it('does not return a different-site case when replaying an old creation key', async () => {
    const service = new WarrantyCasesService(
      { findOne: () => ({ lean: async () => ({ id: 'old-case', siteId: 'b' }) }) } as never,
      { findOne: () => ({ lean: async () => ({ id: 'tech', role: 'TECHNICIAN', authorizedSiteIds: ['a'] }) }) } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    await expect(service.create({ siteId: 'a', idempotencyKey: 'previous' } as any, 'TECHNICIAN', 'tech')).rejects.toThrow('another site');
  });
  it('uses a legacy default only when the assignment list is absent', () => {
    expect(assignedSiteIds({ role: 'TECHNICIAN', defaultSiteId: 'legacy' })).toEqual(['legacy']);
    expect(assignedSiteIds({ role: 'CLERK', defaultSiteId: 'old', authorizedSiteIds: ['new', 'new'] })).toEqual(['new']);
    expect(assignedSiteIds({ role: 'TECHNICIAN', defaultSiteId: 'old', authorizedSiteIds: [] })).toEqual([]);
    expect(() => assertSiteAccess({ role: 'CLERK', authorizedSiteIds: [] }, 'foreign')).toThrow();
    expect(siteScope({ role: 'ADMIN' })).toBeUndefined();
    expect(siteScope({ role: 'service', authorizedSiteIds: ['a'] })).toEqual(['a']);
    expect(siteScope({ role: 'sales', authorizedSiteIds: ['a'] })).toEqual(['a']);
  });
});
