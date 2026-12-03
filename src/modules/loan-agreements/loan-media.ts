import { BadRequestException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { StorageService } from '../../common/storage/storage.service';
import { isInlineImage, parseImageDataUrl } from '../../common/storage/image-data-url';

export const LOAN_MEDIA_ROOT = 'loan-agreements';
const PHOTO_SLOTS = ['front', 'rear', 'driverSide', 'passengerSide', 'odometerDash'] as const;

/**
 * Keeps images out of the loan_agreements documents. Inline (base64) images sent
 * by a client are saved as files through StorageService and replaced by the
 * stored URL, the same way warranty evidence is kept. Values that are already
 * URLs are left alone.
 */
export class LoanMedia {
  constructor(private readonly storage: StorageService) {}

  /** Storage folder for an agreement: loan-agreements/<id>, so media access can find the owning site. */
  folder(agreementId: string) {
    return `${LOAN_MEDIA_ROOT}/${agreementId}`;
  }

  private async save(parsed: { buffer: Buffer; mimeType: string; ext: string }, folder: string, name: string) {
    const fileName = `${name}-${randomBytes(4).toString('hex')}.${parsed.ext}`;
    const stored = await this.storage.uploadFile(parsed.buffer, parsed.mimeType, fileName, folder);
    return stored.url;
  }

  /** A photo must be a real image: anything else sent inline is rejected. */
  async photo(value: string | undefined, folder: string, name: string, label: string): Promise<string | undefined> {
    if (!isInlineImage(value)) return value;
    const parsed = parseImageDataUrl(value);
    if (!parsed) throw new BadRequestException(`${label} is not a valid JPEG, PNG or WebP image.`);
    return this.save(parsed, folder, name);
  }

  /** A signature that is not a real image (drawn path text, a "confirmed" marker) is tiny and kept as sent. */
  async signature(value: string | undefined, folder: string, name: string): Promise<string | undefined> {
    if (!isInlineImage(value)) return value;
    const parsed = parseImageDataUrl(value);
    return parsed ? this.save(parsed, folder, name) : value;
  }

  async photos<T extends Record<string, any> | undefined>(photos: T, folder: string, prefix: string): Promise<T> {
    if (!photos) return photos;
    const out: Record<string, any> = { ...photos };
    for (const slot of PHOTO_SLOTS) {
      if (out[slot]) out[slot] = await this.photo(out[slot], folder, `${prefix}-${slot}`, `The ${slot} photo`);
    }
    return out as T;
  }

  /** The PDF builder draws signatures from data URLs: turn stored signature files back into them in memory only. */
  async withInlineSignatures<T extends Record<string, any>>(agreement: T): Promise<T> {
    const signatures: Record<string, any> | undefined = agreement?.signatures;
    if (!signatures) return agreement;
    const out = { ...signatures };
    for (const key of ['borrowerSignatureDataUrl', 'staffSignatureDataUrl']) {
      const value = out[key];
      if (typeof value === 'string' && /^(https?:\/\/|\/uploads\/)/i.test(value)) {
        const buffer = await this.storage.readFile(value);
        if (buffer) out[key] = `data:image/${/\.png(\?|$)/i.test(value) ? 'png' : /\.webp(\?|$)/i.test(value) ? 'webp' : 'jpeg'};base64,${buffer.toString('base64')}`;
      }
    }
    return { ...agreement, signatures: out };
  }
}
