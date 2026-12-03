import { LoanMedia } from './loan-media';
import { parseImageDataUrl, MAX_INLINE_IMAGE_BYTES } from '../../common/storage/image-data-url';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const url = (mime: string, buf: Buffer) => `data:${mime};base64,${buf.toString('base64')}`;

function storage(files: Record<string, Buffer> = {}) {
  return {
    uploadFile: jest.fn(async (buffer: Buffer, _mime: string, name: string, folder: string) => {
      files[`/uploads/${folder}/${name}`] = buffer;
      return { url: `/uploads/${folder}/${name}` };
    }),
    readFile: jest.fn(async (u: string) => files[u] || null),
  };
}

describe('image data URLs', () => {
  it('accepts JPEG, PNG and WebP by their bytes, not their declared type', () => {
    expect(parseImageDataUrl(url('image/jpeg', JPEG))?.ext).toBe('jpg');
    expect(parseImageDataUrl(url('image/jpeg', PNG))?.mimeType).toBe('image/png');
    expect(parseImageDataUrl(url('image/png', Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'binary')))?.ext).toBe('webp');
  });
  it('returns null for text that only looks like an image', () => {
    expect(parseImageDataUrl('data:image/png;base64,sample_signature')).toBeNull();
    expect(parseImageDataUrl(url('image/gif', Buffer.from('GIF89a')))).toBeNull();
    expect(parseImageDataUrl('M 10,10 L 20,20')).toBeNull();
  });
  it('rejects images over the size cap before decoding', () => {
    const huge = `data:image/jpeg;base64,${'A'.repeat(Math.ceil((MAX_INLINE_IMAGE_BYTES * 4) / 3) + 8)}`;
    expect(() => parseImageDataUrl(huge)).toThrow('10 MB or smaller');
  });
});

describe('LoanMedia', () => {
  it('stores inline photos as files and leaves existing URLs alone', async () => {
    const store = storage();
    const media = new LoanMedia(store as never);
    const out: any = await media.photos({ front: url('image/jpeg', JPEG), rear: '/uploads/lagr_1/old.jpg', driverSide: undefined }, 'lagr_1', 'out');
    expect(out.front).toMatch(/^\/uploads\/lagr_1\/out-front-[0-9a-f]{8}\.jpg$/);
    expect(out.rear).toBe('/uploads/lagr_1/old.jpg');
    expect(store.uploadFile).toHaveBeenCalledTimes(1);
    expect(store.uploadFile.mock.calls[0][0]).toEqual(JPEG);
  });
  it('keeps drawn-path and placeholder signatures as sent, but files real signature images', async () => {
    const store = storage();
    const media = new LoanMedia(store as never);
    expect(await media.signature('M 1,1 L 5,5', 'f', 'sig')).toBe('M 1,1 L 5,5');
    expect(await media.signature('data:image/png;base64,CONFIRMED', 'f', 'sig')).toBe('data:image/png;base64,CONFIRMED');
    expect(await media.signature(url('image/png', PNG), 'f', 'sig')).toMatch(/^\/uploads\/f\/sig-[0-9a-f]{8}\.png$/);
  });
  it('turns stored signature files back into data URLs for the PDF only', async () => {
    const store = storage();
    const media = new LoanMedia(store as never);
    const stored = await media.signature(url('image/png', PNG), 'f', 'sig') as string;
    const record = { signatures: { borrowerSignatureDataUrl: stored, staffSignatureDataUrl: 'M 1,1' } };
    const inline: any = await media.withInlineSignatures(record);
    expect(inline.signatures.borrowerSignatureDataUrl).toBe(url('image/png', PNG));
    expect(inline.signatures.staffSignatureDataUrl).toBe('M 1,1');
    expect(record.signatures.borrowerSignatureDataUrl).toBe(stored);
  });
});
