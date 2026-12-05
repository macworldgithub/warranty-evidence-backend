jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, InjectConnection: () => () => undefined,
  Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
jest.mock('../../common/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../voice-to-tech/voice-to-tech.service', () => ({ VoiceToTechService: class {} }));
jest.mock('../submission-pack/submission-pack.service', () => ({ SubmissionPackService: class {} }));

import { WarrantyCasesController } from './warranty-cases.controller';

const tech = { id: 'tech', role: 'TECHNICIAN', authorizedSiteIds: ['site-a'] };
const file = (mimetype = 'image/jpeg') => ({ buffer: Buffer.from('photo'), mimetype }) as Express.Multer.File;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(saved: any, assess = jest.fn(async () => ({ relevance: { category: 'not_vehicle_related', flagged: true, matches: false, reason: 'A kitten' } }))) {
  const cases = {
    findOne: jest.fn(async () => ({ id: 'case-1', siteId: 'site-a' })),
    uploadEvidence: jest.fn(async () => saved),
    setEvidenceRelevance: jest.fn(async () => undefined),
  };
  const ai = { snapshot: jest.fn(async () => ({ id: 'ai1', relevance: { category: 'matches', flagged: false } })), assess };
  const controller = new WarrantyCasesController(cases as never, { resolveUserFromAuthorization: async () => tech } as never, ai as never);
  return { controller, cases, ai };
}

describe('photo relevance check at upload', () => {
  const saved = { id: 'case-1', evidenceItems: [
    { id: 'ev_old', ruleKey: 'front_vehicle_photo', uploadedAt: '2026-12-01T00:00:00Z' },
    { id: 'ev_new', ruleKey: 'front_vehicle_photo', uploadedAt: '2026-12-05T00:00:00Z' },
  ] };
  beforeEach(() => { process.env.OPENAI_API_KEY = 'test'; });
  afterEach(() => { delete process.env.OPENAI_API_KEY; });

  it('checks a photo the app did not check and saves the verdict on the new evidence item', async () => {
    const { controller, cases, ai } = setup(saved);
    await expect(controller.uploadEvidence('case-1', file(), 'front_vehicle_photo')).resolves.toBe(saved);
    await flush();
    expect(ai.assess).toHaveBeenCalledWith(Buffer.from('photo'), 'front_vehicle_photo');
    expect(cases.setEvidenceRelevance).toHaveBeenCalledWith('case-1', 'ev_new', expect.objectContaining({ category: 'not_vehicle_related', flagged: true }));
  });
  it('reuses the verdict from the app check instead of paying for another model call', async () => {
    const { controller, cases, ai } = setup(saved);
    await controller.uploadEvidence('case-1', file(), 'front_vehicle_photo', undefined, undefined, 'ai1');
    await flush();
    expect(ai.assess).not.toHaveBeenCalled();
    expect(cases.setEvidenceRelevance).toHaveBeenCalledWith('case-1', 'ev_new', { category: 'matches', flagged: false });
  });
  it('does not check videos or documents', async () => {
    const { controller, ai, cases } = setup(saved);
    await controller.uploadEvidence('case-1', file('application/pdf'), 'front_vehicle_photo');
    await flush();
    expect(ai.assess).not.toHaveBeenCalled();
    expect(cases.setEvidenceRelevance).not.toHaveBeenCalled();
  });
  it('never fails or slows an upload when the AI check fails', async () => {
    const { controller, cases } = setup(saved, jest.fn(async () => { throw new Error('AI analysis failed'); }));
    await expect(controller.uploadEvidence('case-1', file(), 'front_vehicle_photo')).resolves.toBe(saved);
    await flush();
    expect(cases.setEvidenceRelevance).not.toHaveBeenCalled();
  });
  it('skips the check when no AI key is configured', async () => {
    delete process.env.OPENAI_API_KEY;
    const { controller, ai } = setup(saved);
    await controller.uploadEvidence('case-1', file(), 'front_vehicle_photo');
    await flush();
    expect(ai.assess).not.toHaveBeenCalled();
  });
});
