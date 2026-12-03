import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import express = require('express');
import request = require('supertest');
import { assertMediaAccess, authorizeUploads } from './media-access';

describe('attachment site authorization', () => {
  const user = { id: 'staff', role: 'TECHNICIAN', authorizedSiteIds: ['site-a'] };
  const records: Record<string, any[]> = {
    warranty_cases: [{ id: 'case-a', siteId: 'site-a' }, { id: 'case-b', siteId: 'site-b' }],
    inspection_media_access: [{ folder: 'inspection_a', siteId: 'site-a' }, { folder: 'inspection_b', siteId: 'site-b' }],
    vehicle_inspections: [],
    loan_agreements: [{ id: 'lagr_a', siteId: 'site-a' }, { id: 'lagr_b', siteId: 'site-b' }],
    warranty_bulletins: [{ id: 'published', status: 'PUBLISHED' }],
  };
  const db: any = { collection: (name: string) => ({ find: () => ({ toArray: async () => records[name] }), findOne: async (query: any) => records[name].find(row => Object.entries(query).every(([key, value]) => row[key] === value)) }) };
  const app = express();
  app.use('/uploads', authorizeUploads({ resolveUserFromAuthorization: async header => {
    if (header === 'Bearer staff') return user;
    if (header === 'Bearer admin') return { ...user, role: 'ADMIN' };
    throw new UnauthorizedException();
  } }, { assertMediaReferences: async (profile, urls) => { for (const url of urls) await assertMediaAccess(db, profile, url); } }), (_req, res) => { res.send('private bytes'); });

  it.each(['/uploads/case-a/photo.jpg', '/uploads/thumbs/case-a/photo.jpg', '/uploads/inspection_a/photo.jpg', '/uploads/loan-agreements/lagr_a/out-front-1234abcd.jpg', '/uploads/thumbs/loan-agreements/lagr_a/out-front-1234abcd.jpg', '/uploads/warranty-bulletins/published.pdf'])('permits assigned site media: %s', async url => {
    await request(app).get(url).set('Authorization', 'Bearer staff').expect(200).expect('Cache-Control', 'private, no-store');
  });
  it.each(['/uploads/case-b/photo.jpg', '/uploads/thumbs/case-b/photo.jpg', '/uploads/inspection_b/photo.jpg', '/uploads/loan-agreements/lagr_b/out-front-1234abcd.jpg', '/uploads/thumbs/loan-agreements/lagr_b/out-front-1234abcd.jpg', '/uploads/unknown/photo.jpg', '/uploads/loan-agreements/photo.jpg', '/uploads/loan-agreements/missing/photo.jpg', '/uploads/lagr_a/out-front-1234abcd.jpg', '/uploads/warranty-bulletins/draft.pdf'])('denies foreign and unowned media: %s', async url => {
    await request(app).get(url + '?siteId=site-a').set('Authorization', 'Bearer staff').set('x-user-role', 'ADMIN').expect(403);
  });
  it('supports authenticated image/video links, checks their live permissions, and rejects anonymous links', async () => {
    await request(app).get('/uploads/case-a/photo.jpg').expect(401);
    await request(app).get('/uploads/case-a/photo.jpg?access_token=staff').expect(200).expect('Referrer-Policy', 'no-referrer');
    await request(app).get('/uploads/case-b/photo.jpg?access_token=staff').expect(403);
    await request(app).get('/uploads/case-b/photo.jpg?access_token=admin').expect(200);
    user.authorizedSiteIds = ['site-b'];
    await request(app).get('/uploads/case-a/photo.jpg?access_token=staff').expect(403);
    user.authorizedSiteIds = ['site-a'];
  });
  it('resolves legacy inspection folders from their original capture owner rather than a copied reference', async () => {
    const original = { id: 'capture', siteId: 'site-b', createdBy: 'other', vin: '1HGCM82633A004352' };
    const folder = 'inspection_' + createHash('sha256').update(JSON.stringify([original.createdBy, original.siteId, original.vin, original.id])).digest('hex');
    records.vehicle_inspections = [{ id: 'copied', createdBy: 'staff', siteId: 'site-a', vin: original.vin }, original];
    await expect(assertMediaAccess(db, user, `/uploads/${folder}/photo.jpg`)).rejects.toThrow('assigned sites');
    await expect(assertMediaAccess(db, { ...user, authorizedSiteIds: ['site-b'] }, `/uploads/${folder}/photo.jpg`)).resolves.toBeUndefined();
    records.vehicle_inspections = [];
  });
  it('rejects cross-site references in new attachments, including S3 URLs used by exports', async () => {
    await expect(assertMediaAccess(db, user, 'https://bucket.s3.ap-southeast-2.amazonaws.com/cases/case-b/photo.jpg')).rejects.toThrow('assigned sites');
    await expect(assertMediaAccess(db, user, '/uploads/case-b/photo.jpg')).rejects.toThrow('assigned sites');
    await expect(assertMediaAccess(db, user, '/uploads/case-a/../case-b/photo.jpg')).rejects.toThrow('Invalid');
    await expect(assertMediaAccess(db, user, './uploads/case-b/photo.jpg')).rejects.toThrow('Upload');
    await expect(assertMediaAccess(db, user, '../../.env')).rejects.toThrow('Upload');
  });
});
