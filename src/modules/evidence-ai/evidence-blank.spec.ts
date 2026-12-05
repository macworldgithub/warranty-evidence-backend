import 'reflect-metadata';
jest.mock('@nestjs/mongoose', () => ({ InjectConnection: () => () => undefined }));

const sharp: typeof import('sharp').default = require('sharp');
import { EvidenceAiService } from './evidence-ai.service';
import { blankRelevance, isBlankImage } from './evidence-relevance';

const flat = (value: number) => sharp({ create: { width: 400, height: 300, channels: 3, background: { r: value, g: value, b: value } } }).jpeg().toBuffer();
// Dim but real: random texture around a low average, like a dark engine bay.
const dimScene = () => {
  const raw = Buffer.alloc(400 * 300 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(10 + Math.random() * 70);
  return sharp(raw, { raw: { width: 400, height: 300, channels: 3 } }).jpeg().toBuffer();
};

describe('blank photo detection', () => {
  const ai = new EvidenceAiService({} as never);

  it('treats an all-black or all-white photo as blank', async () => {
    expect(isBlankImage((await ai.brightness(await flat(0)))!)).toBe(true);
    expect(isBlankImage((await ai.brightness(await flat(4)))!)).toBe(true);
    expect(isBlankImage((await ai.brightness(await flat(255)))!)).toBe(true);
  });
  it('does not treat a mid-grey photo or a dim textured scene as blank', async () => {
    expect(isBlankImage((await ai.brightness(await flat(128)))!)).toBe(false);
    expect(isBlankImage((await ai.brightness(await dimScene()))!)).toBe(false);
  });
  it('gives a clear reason and flags it', () => {
    expect(blankRelevance(1)).toMatchObject({ category: 'not_vehicle_related', flagged: true, reason: expect.stringContaining('black') });
    expect(blankRelevance(255)).toMatchObject({ flagged: true, reason: expect.stringContaining('white') });
  });
  it('skips the model for a blank photo and does not call the AI', async () => {
    process.env.OPENAI_API_KEY = 'test';
    const fetchMock = jest.spyOn(global, 'fetch');
    const result = await ai.assess(await flat(0), 'front_vehicle_photo');
    expect(result.relevance.flagged).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
    delete process.env.OPENAI_API_KEY;
  });
  it('cannot be measured for a corrupt file, so it is left to the model', async () => {
    expect(await ai.brightness(Buffer.from('not an image'))).toBeNull();
  });
});
