jest.mock('../auth/auth.module', () => ({ AuthModule: class {} }));
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('../sites/sites.module', () => ({ SitesModule: class {} }));
jest.mock('../sites/sites.service', () => ({ SitesService: class {} }));
jest.mock('../../common/storage/storage.service', () => ({ StorageService: class {} }));
import { Test } from '@nestjs/testing';
import { ForbiddenException, UnauthorizedException, INestApplication } from '@nestjs/common';
import request = require('supertest');
import { MediaController } from './media.module';
import { AuthService } from '../auth/auth.service';
import { SitesService } from '../sites/sites.service';
import { StorageService } from '../../common/storage/storage.service';

describe('private S3 attachment endpoint', () => {
  let app: INestApplication;
  const sign = jest.fn(async () => 'https://private-s3.test/read?signed=test');
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [MediaController], providers: [
      { provide: AuthService, useValue: { resolveUserFromAuthorization: async (header: string) => {
        if (header !== 'Bearer staff') throw new UnauthorizedException();
        return { id: 'staff', role: 'CLERK', authorizedSiteIds: ['site-a'] };
      } } },
      { provide: SitesService, useValue: { assertMediaReferences: async (_user: any, urls: string[]) => {
        if (urls[0].includes('case-b')) throw new ForbiddenException();
      } } },
      { provide: StorageService, useValue: { isManagedS3Url: (url: string) => typeof url === 'string' && url.startsWith('https://bucket.s3.ap-southeast-2.amazonaws.com/cases/'), getReadUrl: sign } },
    ] }).compile();
    app = module.createNestApplication(); await app.init();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { sign.mockClear(); });
  const url = 'https://bucket.s3.ap-southeast-2.amazonaws.com/cases/case-a/photo.jpg';
  it('authorizes the folder before issuing a short-lived download URL', async () => {
    await request(app.getHttpServer()).get('/media').query({ url, access_token: 'staff' }).expect(307).expect('Location', 'https://private-s3.test/read?signed=test').expect('Cache-Control', 'private, no-store');
    expect(sign).toHaveBeenCalledWith(url, 60);
  });
  it('does not sign foreign-site files, arbitrary hosts, or anonymous requests', async () => {
    await request(app.getHttpServer()).get('/media').query({ url }).expect(401);
    await request(app.getHttpServer()).get('/media').query({ url: url.replace('case-a', 'case-b'), access_token: 'staff' }).expect(403);
    await request(app.getHttpServer()).get('/media').query({ url: 'https://evil.test/cases/case-a/photo.jpg', access_token: 'staff' }).expect(400);
    expect(sign).not.toHaveBeenCalled();
  });
});
