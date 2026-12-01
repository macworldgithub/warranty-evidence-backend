import { describe, it as nodeIt, before as beforeAll, after as afterAll, beforeEach } from 'node:test';
import { expect } from 'expect';
const it = Object.assign(nodeIt, { each: (values: string[]) => (name: string, fn: (value: string) => Promise<void>) => { for (const value of values) nodeIt(name.replace('%s', value), () => fn(value)); } });
import 'reflect-metadata';
import { INestApplication, Module, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import mongoose from 'mongoose';
import request = require('supertest');
import { WarrantyCasesController } from '../src/modules/warranty-cases/warranty-cases.controller';
import { WarrantyCasesService } from '../src/modules/warranty-cases/warranty-cases.service';
import { WarrantyCaseSchema } from '../src/schemas/warranty-case.schema';
import { BrandPacksController } from '../src/modules/brand-packs/brand-packs.controller';
import { BrandPacksService } from '../src/modules/brand-packs/brand-packs.service';
import { CHERY_EVIDENCE_RULES } from '../src/modules/brand-packs/chery-evidence-rules';
import { AuthService } from '../src/modules/auth/auth.service';
import { EvidenceAiService } from '../src/modules/evidence-ai/evidence-ai.service';

// Exercise real HTTP routing, DTO validation, controllers, rules, services and
// Mongoose casting/validation. Only persistence and external providers are local
// adapters; this suite never opens a production DB, sends mail or writes to S3.
describe('evidence HTTP integration', () => {
  let app: INestApplication;
  const records = new Map<string, any>();
  const files = new Map<string, Buffer>();
  const profiles = {
    tech: { id: 'tech', username: 'tech', name: 'Test Technician', role: 'TECHNICIAN', authorizedSiteIds: ['test-site'] },
    other: { id: 'other', username: 'other', name: 'Other Technician', role: 'TECHNICIAN', authorizedSiteIds: ['test-site'] },
    clerk: { id: 'clerk', username: 'clerk', name: 'Test Clerk', role: 'CLERK', authorizedSiteIds: ['test-site'] },
    outsider: { id: 'outsider', name: 'Other Clerk', role: 'CLERK', authorizedSiteIds: ['other-site'] },
    admin: { id: 'admin', name: 'Administrator', role: 'ADMIN', authorizedSiteIds: [] },
  };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const pdf = Buffer.from('%PDF-1.7\nScanned Technical Hotline case\n%%EOF');
  let sequence = 0;
  const query = (value: any) => ({ lean: async () => value, sort: () => query(value) });

  beforeAll(async () => {
    const CaseModel = mongoose.model('EvidenceHttpCase', WarrantyCaseSchema);
    CaseModel.prototype.save = async function () {
      await this.validate();
      records.set(this.get('id'), this.toObject());
      return this;
    } as any;
    CaseModel.findOne = ((filter: Record<string, unknown>) => {
      const raw = [...records.values()].find(record => Object.entries(filter).every(([key, value]) => record[key] === value));
      const document = raw ? CaseModel.hydrate(raw) : null;
      return { ...query(raw || null), then: (resolve: any, reject: any) => Promise.resolve(document).then(resolve, reject) };
    }) as any;
    const common = { id: 'brandpack_common_v1', brandId: 'brand_common', brandName: 'Common', status: 'PUBLISHED', version: 1, name: 'Common', rules: [] };
    const chery = { ...common, id: 'brandpack_chery_v1', brandId: 'brand_chery', rules: CHERY_EVIDENCE_RULES };
    const packModel = { findOne: (filter: any) => query(filter.id === common.id ? common : filter.brandId === 'brand_chery' ? chery : null) };
    const brandModel = { findOne: (filter: any) => query({ id: filter.id, name: filter.id, activeBrandPackId: common.id }) };
    const packs = new BrandPacksService(packModel as never, brandModel as never);
    packs.onModuleInit = async () => undefined;
    const users = {
      findOne: (filter: any) => query(Object.values(profiles).find(user => user.id === filter.id)),
      find: () => query([]),
    };
    const storage = { uploadFile: async (buffer: Buffer, _mime: string, filename: string) => {
      const url = `/uploads/test-${files.size}-${filename}`;
      files.set(url, Buffer.from(buffer));
      return { url, oemFileName: filename };
    } };
    const notifications = new Proxy({}, { get: () => async () => undefined });
    const cases = new WarrantyCasesService(CaseModel as never, users as never, packs, storage as never, notifications as never, { findOne: async () => ({ name: 'Test Workshop' }), assertMediaReferences: async () => undefined } as never, {} as never);
    cases.onModuleInit = async () => undefined;
    const auth = { resolveUserFromAuthorization: async (header?: string) => {
      const user = profiles[(header || '').replace(/^Bearer /, '') as keyof typeof profiles];
      if (!user) throw new UnauthorizedException();
      return user;
    } };
    @Module({ controllers: [WarrantyCasesController, BrandPacksController], providers: [
      { provide: WarrantyCasesService, useValue: cases }, { provide: BrandPacksService, useValue: packs },
      { provide: AuthService, useValue: auth }, { provide: EvidenceAiService, useValue: {} },
    ] })
    class EvidenceTestModule {}
    app = await NestFactory.create(EvidenceTestModule, { logger: ['error'] });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
    await app.init();
  });
  afterAll(async () => { await app?.close(); mongoose.deleteModel('EvidenceHttpCase'); });
  beforeEach(() => { records.clear(); files.clear(); });

  const api = () => request(app.getHttpServer());
  async function create(overrides: Record<string, unknown> = {}) {
    const response = await api().post('/api/v1/warranty-cases').auth('tech', { type: 'bearer' }).send({
      siteId: 'test-site', brandId: 'brand_kia', roNumber: `HTTP-${++sequence}`, vin: 'KNA00000000000001', odometer: 100,
      make: 'Kia', model: 'Test', year: 2026, powertrain: 'ICE', technicianId: 'tech', technicianName: 'Test Technician',
      concernTitle: 'Test defect', faultCategory: 'General / other (Tier 1 only)', partReplaced: false,
      noiseFault: false, diagnosticsAvailable: false, repairStage: 'Pre-repair only',
      submissionType: 'CLAIM', concernType: 'VISUAL', causalPartNumber: 'OEM-123', ...overrides,
    }).expect(201);
    return response.body;
  }
  const requirements = async (id: string) => (await api().get(`/api/v1/warranty-cases/${id}/evidence-requirements`).auth('tech', { type: 'bearer' }).expect(200)).body;
  async function upload(id: string, rule: any, role = 'tech') {
    const [mime, buffer, extension] = rule.mediaType === 'document' ? ['application/pdf', pdf, 'pdf'] : rule.mediaType === 'video' ? ['video/mp4', Buffer.from('video test bytes'), 'mp4'] : ['image/png', png, 'png'];
    return api().post(`/api/v1/warranty-cases/${id}/evidence/upload`).auth(role, { type: 'bearer' })
      .field('ruleKey', rule.ruleKey).field('evidenceName', rule.name).attach('file', buffer as Buffer, { filename: `evidence.${extension}`, contentType: mime as string });
  }
  async function complete(id: string, omit: string[] = []) {
    for (const rule of (await requirements(id)).requiredRules) {
      if (rule.mediaType !== 'text' && !omit.includes(rule.ruleKey)) {
        const response = await upload(id, rule);
        expect(response.status).toBe(201);
      }
    }
  }

  it.each(['brand_chery', 'brand_kia', 'brand_isuzu_ute'])('%s persists evidence and blocks each missing minimum at both submission stages', async brandId => {
    const created = await create({ brandId, concernType: 'BOTH' });
    const required = await requirements(created.id);
    expect(required.missingRules.map((rule: any) => rule.ruleKey)).toEqual(expect.arrayContaining(['technical_hotline_pdf', 'odometer_out_photo']));
    await complete(created.id, ['technical_hotline_pdf']);
    await api().post(`/api/v1/warranty-cases/${created.id}/submit-from-workshop`).auth('tech', { type: 'bearer' }).send({ checklistSummary: { isReadyForSubmission: true } }).expect(400);
    await api().post(`/api/v1/warranty-cases/${created.id}/mark-submitted`).auth('clerk', { type: 'bearer' }).send({ claimNumber: 'CLAIM-1' }).expect(400);
    const uploaded = await upload(created.id, { ruleKey: 'technical_hotline_pdf', name: 'Hotline PDF', mediaType: 'document' });
    expect(uploaded.status).toBe(201);
    const saved = (await api().get(`/api/v1/warranty-cases/${created.id}`).auth('clerk', { type: 'bearer' }).expect(200)).body;
    const hotline = saved.evidenceItems.find((item: any) => item.ruleKey === 'technical_hotline_pdf');
    expect(hotline).toMatchObject({ uploadedByRole: 'TECHNICIAN', uploadedByUserId: 'tech', mimeTypeVerified: 'application/pdf' });
    expect(files.get(hotline.storageUrl)).toEqual(pdf);
    expect((await requirements(created.id)).missingRules).toEqual([]);
    const requiredRules = (await requirements(created.id)).requiredRules;
    const minimumKeys = brandId === 'brand_chery'
      ? ['vin_presentation', 'odometer_presentation', 'odometer_out_photo', 'failure_images', 'fault_video', 'part_barcode', 'technical_hotline_pdf']
      : ['vin_photo', 'odometer_photo', 'odometer_out_photo', 'fault_closeup', 'video_before', 'technical_hotline_pdf'];
    const record = records.get(created.id);
    const originalItems = record.evidenceItems;
    for (const key of minimumKeys) {
      record.evidenceItems = originalItems.filter((item: any) => item.ruleKey !== key);
      const blocked = await api().post(`/api/v1/warranty-cases/${created.id}/submit-from-workshop`).auth('tech', { type: 'bearer' }).send({}).expect(400);
      expect(blocked.body.message).toContain(requiredRules.find((rule: any) => rule.ruleKey === key).name);
      await api().post(`/api/v1/warranty-cases/${created.id}/mark-submitted`).auth('clerk', { type: 'bearer' }).send({ claimNumber: 'CLAIM-1' }).expect(400);
    }
    record.evidenceItems = originalItems;
    record.causalPartNumber = '   ';
    await api().post(`/api/v1/warranty-cases/${created.id}/submit-from-workshop`).auth('tech', { type: 'bearer' }).send({}).expect(400);
    await api().post(`/api/v1/warranty-cases/${created.id}/mark-submitted`).auth('clerk', { type: 'bearer' }).send({ claimNumber: 'CLAIM-1' }).expect(400);
    record.causalPartNumber = 'OEM-123';
    await api().post(`/api/v1/warranty-cases/${created.id}/submit-from-workshop`).auth('tech', { type: 'bearer' }).send({}).expect(201);
    const submitted = await api().post(`/api/v1/warranty-cases/${created.id}/mark-submitted`).auth('clerk', { type: 'bearer' }).send({ claimNumber: 'CLAIM-1' }).expect(201);
    expect(submitted.body.status).toBe('Submitted');
    await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('tech', { type: 'bearer' }).send({ submissionType: 'PWA' }).expect(400);
  });

  it('Chery PWA survives reload, omits Odometer Out, and becomes incomplete on conversion to a claim', async () => {
    const created = await create({ brandId: 'brand_chery', submissionType: 'PWA' });
    await complete(created.id);
    expect((await requirements(created.id)).requiredRules.some((rule: any) => rule.ruleKey === 'odometer_out_photo')).toBe(false);
    await api().post(`/api/v1/warranty-cases/${created.id}/submit-from-workshop`).auth('tech', { type: 'bearer' }).send({}).expect(201);
    const patched = await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('clerk', { type: 'bearer' }).send({ submissionType: 'CLAIM', causalPartNumber: '  OEM-456  ' }).expect(200);
    expect(patched.body).toMatchObject({ submissionType: 'CLAIM', causalPartNumber: 'OEM-456' });
    expect((await requirements(created.id)).missingRules.map((rule: any) => rule.ruleKey)).toEqual(['odometer_out_photo']);
    await api().post(`/api/v1/warranty-cases/${created.id}/mark-submitted`).auth('clerk', { type: 'bearer' }).send({ claimNumber: 'CLAIM-2' }).expect(400);
  });

  it('validates request enums, keeps causal number required without replacement, and protects case ownership', async () => {
    const created = await create({ causalPartNumber: '  ', partReplaced: false });
    expect((await requirements(created.id)).missingRules.map((rule: any) => rule.ruleKey)).toContain('causal_part_number');
    for (const changes of [{ submissionType: 'INVALID' }, { concernType: 'INVALID' }, { causalPartNumber: 123 }]) {
      await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('tech', { type: 'bearer' }).send(changes).expect(400);
    }
    await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('other', { type: 'bearer' }).send({ causalPartNumber: 'OTHER' }).expect(403);
    await api().get(`/api/v1/warranty-cases/${created.id}/evidence-requirements`).auth('outsider', { type: 'bearer' }).expect(403);
    await api().get(`/api/v1/warranty-cases/${created.id}/evidence-requirements`).expect(401);
  });

  it('retries case creation without duplicating a case after a lost response', async () => {
    const first = await create({ idempotencyKey: 'offline-evidence-draft' });
    const retry = await create({ idempotencyKey: 'offline-evidence-draft' });
    expect(retry.id).toBe(first.id);
    expect(records.size).toBe(1);
  });

  it('metadata edits preserve case ownership and evidence provider records', async () => {
    const created = await create();
    await upload(created.id, { ruleKey: 'technical_hotline_pdf', name: 'Hotline', mediaType: 'document' }, 'clerk');
    await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('clerk', { type: 'bearer' }).send({ siteId: 'other-site', powertrain: 'EV' }).expect(403);
    const unchanged = await api().get(`/api/v1/warranty-cases/${created.id}`).auth('clerk', { type: 'bearer' }).expect(200);
    expect(unchanged.body.siteId).toBe('test-site');
    expect(unchanged.body.powertrain).toBe(created.powertrain);
    const response = await api().patch(`/api/v1/warranty-cases/${created.id}`).auth('clerk', { type: 'bearer' }).send({ technicianId: 'other', siteId: 'test-site', brandId: 'brand_chery', powertrain: 'EV', uploadedByRole: 'TECHNICIAN' }).expect(200);
    expect(response.body).toMatchObject({ technicianId: 'tech', siteId: 'test-site', brandId: 'brand_kia', powertrain: 'EV' });
    expect(response.body.evidenceItems.find((item: any) => item.ruleKey === 'technical_hotline_pdf').uploadedByRole).toBe('CLERK');
    expect((await requirements(created.id)).missingRules.map((rule: any) => rule.ruleKey)).toContain('technical_hotline_pdf');
  });

  it.each(['EV', 'ICE'])('Kia %s applies PDF upload permissions using authenticated roles', async powertrain => {
    const created = await create({ powertrain });
    const hotline = { ruleKey: 'technical_hotline_pdf', name: 'Hotline', mediaType: 'document' };
    const clerkUpload = await upload(created.id, hotline, 'clerk');
    expect(clerkUpload.status).toBe(powertrain === 'EV' ? 403 : 201);
    const spoofed = await api().post(`/api/v1/warranty-cases/${created.id}/evidence/upload`).auth('clerk', { type: 'bearer' }).set('X-User-Role', 'TECHNICIAN').field('ruleKey', 'technical_hotline_pdf').field('uploadedByRole', 'TECHNICIAN').attach('file', pdf, { filename: 'hotline.pdf', contentType: 'application/pdf' });
    expect(spoofed.status).toBe(powertrain === 'EV' ? 403 : 201);
    if (powertrain === 'ICE') expect(spoofed.body.evidenceItems.find((item: any) => item.ruleKey === 'technical_hotline_pdf').uploadedByRole).toBe('CLERK');
    await api().post(`/api/v1/warranty-cases/${created.id}/evidence`).auth('tech', { type: 'bearer' }).send({ ruleKey: 'technical_hotline_pdf', name: 'Fake', mediaType: 'document', storageUrl: '/uploads/fake.pdf', mimeTypeVerified: 'application/pdf', uploadedByRole: 'TECHNICIAN' }).expect(400);
    await api().post(`/api/v1/warranty-cases/${created.id}/evidence/upload`).auth('tech', { type: 'bearer' }).field('ruleKey', 'technical_hotline_pdf').attach('file', png, { filename: 'fake.pdf', contentType: 'application/pdf' }).expect(400);
  });
});
