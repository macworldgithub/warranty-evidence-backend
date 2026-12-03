import { createHash } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type { Connection } from 'mongoose';
import { assertSiteAccess } from './site-access';
import type { RequestHandler } from 'express';

type MediaUser = { id: string; role: string; authorizedSiteIds?: string[]; defaultSiteId?: string };

export function authorizeUploads(
  auth: { resolveUserFromAuthorization(header?: string): Promise<MediaUser> },
  sites: { assertMediaReferences(user: any, urls: string[]): Promise<void> },
): RequestHandler {
  return async (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const token = typeof req.query.access_token === 'string' ? `Bearer ${req.query.access_token}` : undefined;
      const user = await auth.resolveUserFromAuthorization(req.headers.authorization || token);
      await sites.assertMediaReferences(user, [req.originalUrl.split('?')[0]]);
      next();
    } catch (error) {
      const status = typeof error.getStatus === 'function' ? error.getStatus() : 500;
      res.status(status).json({ message: status === 500 ? 'Attachment unavailable.' : error.message });
    }
  };
}

// Use the owner of the storage folder, not a client-supplied siteId or a case
// that merely references a URL. This also prevents copying another site's file
// into an otherwise authorized case and downloading it through the ZIP export.
export async function assertMediaAccess(db: Connection, user: MediaUser, url: string): Promise<void> {
  if (!url) return;
  if (typeof url !== 'string') throw new ForbiddenException('Invalid attachment path.');
  if (url.startsWith('data:')) return;
  if (!/^(https?:\/\/|\/uploads\/)/i.test(url)) throw new ForbiddenException('Upload local attachments before referencing them.');
  if (!/^((https?:\/\/[^/]+)?\/uploads\/|https?:\/\/[^/]+\/cases\/)/i.test(url)) return;
  let pathname: string;
  try { pathname = decodeURIComponent(url.split('?')[0]); }
  catch { throw new ForbiddenException('Invalid attachment path.'); }
  if (pathname.split('/').some(part => part === '..' || part === '.') || pathname.includes('\\')) throw new ForbiddenException('Invalid attachment path.');
  const path = new URL(pathname, 'https://local.test').pathname;
  const pieces = path.split('/').filter(Boolean);
  const rest = pieces.slice(pieces[0] === 'uploads' && pieces[1] === 'thumbs' ? 2 : 1);
  let folder = rest[0];
  if (!folder) throw new ForbiddenException('Invalid attachment path.');
  if (user.role === 'ADMIN') return;
  if (folder === 'warranty-bulletins') {
    const bulletin = await db.collection('warranty_bulletins').findOne({ id: pieces[pieces.length - 1]?.replace(/\.pdf$/, ''), status: 'PUBLISHED' });
    if (bulletin) return;
    throw new ForbiddenException('This bulletin is unavailable.');
  }
  const warrantyCase = await db.collection('warranty_cases').findOne({ id: folder });
  if (warrantyCase) { assertSiteAccess(user, warrantyCase.siteId); return; }
  // Loan photos and signatures live in loan-agreements/<agreement id>/.
  if (folder === 'loan-agreements') {
    const loan = rest[1] ? await db.collection('loan_agreements').findOne({ id: rest[1] }, { projection: { siteId: 1 } }) : null;
    if (!loan) throw new ForbiddenException('This attachment has no authorized site.');
    assertSiteAccess(user, loan.siteId);
    return;
  }
  const uploaded = await db.collection('inspection_media_access').findOne({ folder });
  if (uploaded) { assertSiteAccess(user, uploaded.siteId); return; }
  // Existing inspection uploads predate the folder ownership registry.
  const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const candidates = await db.collection('vehicle_inspections').find({ $or: [
    { 'inspection.evidenceItems.storageUrl': url.split('?')[0] },
    { 'inspection.evidenceItems.storageUrl': { $regex: `^(https?://[^/]+)?${escapedPath}$` } },
    { 'inspection.evidenceItems.serverUrl': url.split('?')[0] },
  ] }).toArray();
  for (const inspection of candidates) {
    const ownerFolder = 'inspection_' + createHash('sha256').update(JSON.stringify([
      inspection.createdBy, inspection.siteId, inspection.vin, inspection.id,
    ])).digest('hex');
    if (ownerFolder !== folder) continue;
    assertSiteAccess(user, inspection.siteId);
    return;
  }
  throw new ForbiddenException('This attachment has no authorized site.');
}
