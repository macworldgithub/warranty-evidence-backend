import { BadRequestException } from '@nestjs/common';

/** Largest image accepted when a client sends an inline (base64) image. */
export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;

export interface ParsedImage {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
}

export const isInlineImage = (value: unknown): value is string =>
  typeof value === 'string' && /^data:image\//i.test(value);

function sniff(buffer: Buffer): ParsedImage['mimeType'] | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Decode a `data:image/...;base64,` value. Returns null when the value is not a
 * real JPEG, PNG or WebP (the bytes are checked, not the declared type), and
 * throws when a real image is larger than the size cap.
 */
export function parseImageDataUrl(value: string): ParsedImage | null {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
  if (!match) return null;
  const encoded = match[1].replace(/\s+/g, '');
  // Reject oversized input before decoding it into memory.
  if (Math.floor(encoded.length * 0.75) > MAX_INLINE_IMAGE_BYTES) {
    throw new BadRequestException(`Images must be ${MAX_INLINE_IMAGE_BYTES / 1024 / 1024} MB or smaller.`);
  }
  const buffer = Buffer.from(encoded, 'base64');
  const mimeType = sniff(buffer);
  if (!mimeType) return null;
  return { buffer, mimeType, ext: mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp' };
}
