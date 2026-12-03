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

const MARKER = ';base64,';

/**
 * Cheap check of a `data:image/...;base64,` value: looks only at the first few
 * bytes (never decodes or scans the whole string) so it stays fast on multi-MB
 * photos. Returns null unless the bytes are a real JPEG, PNG or WebP, and throws
 * when the image would exceed the size cap.
 */
export function inspectImageDataUrl(value: string): (Omit<ParsedImage, 'buffer'> & { payloadStart: number; approxBytes: number }) | null {
  if (!isInlineImage(value)) return null;
  const marker = value.indexOf(MARKER, 5);
  if (marker < 0 || marker > 60) return null;
  const payloadStart = marker + MARKER.length;
  const approxBytes = Math.floor((value.length - payloadStart) * 0.75);
  if (approxBytes > MAX_INLINE_IMAGE_BYTES) {
    throw new BadRequestException(`Images must be ${MAX_INLINE_IMAGE_BYTES / 1024 / 1024} MB or smaller.`);
  }
  const head = Buffer.from(value.slice(payloadStart, payloadStart + 64).replace(/\s+/g, ''), 'base64');
  const mimeType = sniff(head);
  if (!mimeType) return null;
  return { mimeType, ext: mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp', payloadStart, approxBytes };
}

/** Decode a `data:image/...;base64,` value into bytes. Null for anything that is not a real JPEG, PNG or WebP. */
export function parseImageDataUrl(value: string): ParsedImage | null {
  const info = inspectImageDataUrl(value);
  if (!info) return null;
  const buffer = Buffer.from(value.slice(info.payloadStart).replace(/\s+/g, ''), 'base64');
  return { buffer, mimeType: info.mimeType, ext: info.ext };
}
