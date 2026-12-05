import 'reflect-metadata';
jest.mock('@nestjs/mongoose', () => ({ InjectConnection: () => () => undefined }));
jest.mock('sharp', () => () => ({ rotate: () => ({ resize: () => ({ jpeg: () => ({ toBuffer: async () => Buffer.from('jpeg') }) }) }) }));

import { EvidenceAiService } from './evidence-ai.service';
import { describeExpectation, toRelevance } from './evidence-relevance';

const photo = (bytes = 'photo-one') => ({ buffer: Buffer.from(bytes), mimetype: 'image/jpeg' }) as Express.Multer.File;
const answer = (category: string, reason = 'ok') => ({
  ok: true,
  json: async () => ({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({
    quality: 'clear', view: 'front', findings: '', vin: '', odometer: '', notes: '', relevance: { category, reason } }) }] }] }),
});

function service() {
  const rows: any[] = [];
  const collection = {
    findOne: jest.fn(async (q: any) => rows.find(r => r.userId === q.userId && r.ruleKey === q.ruleKey && r.imageHash === q.imageHash && r.model === q.model && r.relevance)),
    insertOne: jest.fn(async (r: any) => { rows.push(r); }),
  };
  return { ai: new EvidenceAiService({ collection: () => collection } as never), collection };
}

describe('photo relevance', () => {
  beforeEach(() => { process.env.OPENAI_API_KEY = 'test'; });
  afterEach(() => { delete process.env.OPENAI_API_KEY; jest.restoreAllMocks(); });

  it('flags only photos that are clearly the wrong view or unrelated to the vehicle', () => {
    expect(toRelevance('matches', 'x')).toMatchObject({ matches: true, flagged: false });
    expect(toRelevance('wrong_view', 'x')).toMatchObject({ matches: false, flagged: true });
    expect(toRelevance('not_vehicle_related', 'x')).toMatchObject({ matches: false, flagged: true });
    expect(toRelevance('unreadable', 'x')).toMatchObject({ matches: false, flagged: false });
    expect(toRelevance('cannot_tell', 'x')).toMatchObject({ matches: false, flagged: false });
  });
  it('treats an unknown or missing verdict as not flagged', () => {
    expect(toRelevance('banana', undefined)).toEqual({ category: 'cannot_tell', matches: false, flagged: false, reason: '' });
    expect(toRelevance(undefined, 42).flagged).toBe(false);
  });
  it('judges photos of items against what was asked, not whether they show a whole car', () => {
    expect(describeExpectation('vin_photo')).toMatch(/VIN/);
    expect(describeExpectation('odometer_photo')).toMatch(/odometer/);
    expect(describeExpectation('diagnostic_evidence')).toMatch(/diagnostic/);
    expect(describeExpectation('some_new_brand_rule')).toMatch(/some_new_brand_rule/);
  });

  it('counts a completely black image as unrelated and keeps unreadable for photos with real content', async () => {
    const { RELEVANCE_INSTRUCTIONS } = await import('./evidence-relevance');
    expect(RELEVANCE_INSTRUCTIONS).toMatch(/completely black, white or blank/);
    expect(RELEVANCE_INSTRUCTIONS).toMatch(/never use this for an image that is entirely black or blank/);
  });
  it('does not judge left versus right or how close a fault photo is, which the model cannot do reliably', async () => {
    const { RELEVANCE_INSTRUCTIONS } = await import('./evidence-relevance');
    expect(describeExpectation('passenger_side_photo')).toMatch(/either side is acceptable/);
    expect(describeExpectation('driver_side_photo')).toMatch(/do not judge left versus right/);
    expect(describeExpectation('fault_closeup')).toMatch(/close or a wider view/);
    expect(RELEVANCE_INSTRUCTIONS).toMatch(/never use it for a different distance, angle or left versus right/);
  });
  it('accepts any normal vehicle photo for the optional modifications slot', () => {
    expect(describeExpectation('modifications_photo')).toMatch(/any normal photo of the vehicle/);
  });

  it('returns the verdict with the analysis and saves it on the record', async () => {
    const { ai, collection } = service();
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(answer('not_vehicle_related', 'A person, not the car') as never);
    const result: any = await ai.analyze(photo(), 'front_vehicle_photo', 'tech');
    expect(result.relevance).toEqual({ category: 'not_vehicle_related', matches: false, flagged: true, reason: 'A person, not the car' });
    expect(collection.insertOne.mock.calls[0][0].relevance.flagged).toBe(true);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as any).body);
    expect(body.input[0].content[0].text).toContain('front of the vehicle');
    expect(body.text.format.schema.required).toContain('relevance');
  });
  it('does not pay for the same photo and rule twice', async () => {
    const { ai } = service();
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(answer('matches') as never);
    const first: any = await ai.analyze(photo('same'), 'vin_photo', 'tech');
    const second: any = await ai.analyze(photo('same'), 'vin_photo', 'tech');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.id).toBe(first.id);
    await ai.analyze(photo('different'), 'vin_photo', 'tech');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('treats a model answer with an unexpected category as not flagged', async () => {
    const { ai } = service();
    jest.spyOn(global, 'fetch').mockResolvedValue(answer('weird') as never);
    expect(((await ai.analyze(photo(), 'rear_vehicle_photo', 'tech')) as any).relevance.flagged).toBe(false);
  });
});
