import { Controller, Get, Headers, Module, Query, Res, BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { SitesModule } from '../sites/sites.module';
import { SitesService } from '../sites/sites.service';
import { StorageService } from '../../common/storage/storage.service';

@Controller('media')
export class MediaController {
  constructor(private readonly auth: AuthService, private readonly sites: SitesService, private readonly storage: StorageService) {}

  @Get()
  async download(@Query('url') url: string, @Query('access_token') token: string | undefined, @Headers('authorization') authorization: string | undefined, @Res() response: Response) {
    const user = await this.auth.resolveUserFromAuthorization(authorization || (typeof token === 'string' ? `Bearer ${token}` : undefined));
    if (!this.storage.isManagedS3Url(url)) throw new BadRequestException('Select an attachment from the configured storage bucket.');
    await this.sites.assertMediaReferences(user, [url]);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.redirect(307, await this.storage.getReadUrl(url, 60));
  }
}

@Module({ imports: [AuthModule, SitesModule], controllers: [MediaController] })
export class MediaModule {}
