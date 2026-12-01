import { assertMediaAccess } from '../../common/media-access';
import type { UserProfileDto } from '../auth/auth.service';
import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsArray, IsOptional, IsBoolean } from 'class-validator';
import { Site, SiteDocument } from '../../schemas/site.schema';

export class SiteDto {
  @ApiProperty({ example: 'site_cranbourne_byd' })
  id: string;

  @ApiProperty({ example: 'Booran BYD Cranbourne' })
  name: string;

  @ApiProperty({ example: 'Cranbourne Hyundai' })
  dealership: string;

  @ApiProperty({ example: 'Cranbourne' })
  region: string;

  @ApiProperty({ example: 'Neil' })
  operator: string;

  @ApiProperty({ example: 'South Gippsland Hwy, Cranbourne VIC' })
  location: string;

  @ApiProperty({ example: 'CR-' })
  roPrefix: string;

  @ApiProperty({ example: ['brand_byd'] })
  authorizedBrandIds: string[];

  @ApiProperty({ example: true })
  isActive: boolean;

  @ApiPropertyOptional({ example: -38.0992 })
  latitude?: number;

  @ApiPropertyOptional({ example: 145.2813 })
  longitude?: number;

  @ApiPropertyOptional({ example: 200 })
  geofenceRadiusMeters?: number;

  @ApiPropertyOptional({ example: true })
  geofenceEnabled?: boolean;
}

export class CreateSiteDto {
  @ApiProperty({ example: 'Booran Berwick Commercials' })
  @IsString()
  name: string;

  @ApiPropertyOptional({ example: 'Cranbourne Hyundai' })
  @IsOptional()
  @IsString()
  dealership?: string;

  @ApiPropertyOptional({ example: 'Cranbourne' })
  @IsOptional()
  @IsString()
  region?: string;

  @ApiPropertyOptional({ example: 'Neil' })
  @IsOptional()
  @IsString()
  operator?: string;

  @ApiProperty({ example: 'Princes Hwy, Berwick VIC' })
  @IsString()
  location: string;

  @ApiProperty({ example: 'BER-' })
  @IsString()
  roPrefix: string;

  @ApiPropertyOptional({ example: ['brand_toyota', 'brand_ford'] })
  @IsOptional()
  @IsArray()
  authorizedBrandIds?: string[];

  @ApiPropertyOptional({ example: -38.0315 })
  @IsOptional()
  latitude?: number;

  @ApiPropertyOptional({ example: 145.3444 })
  @IsOptional()
  longitude?: number;

  @ApiPropertyOptional({ example: 200 })
  @IsOptional()
  geofenceRadiusMeters?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  geofenceEnabled?: boolean;
}

export class UpdateSiteDto {
  @ApiPropertyOptional({ example: 'Booran Berwick Multi-Franchise' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'Cranbourne Hyundai' })
  @IsOptional()
  @IsString()
  dealership?: string;

  @ApiPropertyOptional({ example: 'Cranbourne' })
  @IsOptional()
  @IsString()
  region?: string;

  @ApiPropertyOptional({ example: 'Neil' })
  @IsOptional()
  @IsString()
  operator?: string;

  @ApiPropertyOptional({ example: 'Main St, Berwick VIC' })
  @IsOptional()
  @IsString()
  location?: string;

  @ApiPropertyOptional({ example: 'BRW-' })
  @IsOptional()
  @IsString()
  roPrefix?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ example: -38.0315 })
  @IsOptional()
  latitude?: number;

  @ApiPropertyOptional({ example: 145.3444 })
  @IsOptional()
  longitude?: number;

  @ApiPropertyOptional({ example: 200 })
  @IsOptional()
  geofenceRadiusMeters?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  geofenceEnabled?: boolean;
}

export class UpdateSiteBrandsDto {
  @ApiProperty({ example: ['brand_byd', 'brand_toyota'] })
  @IsArray()
  authorizedBrandIds: string[];
}

@Injectable()
export class SitesService implements OnModuleInit {
  constructor(
    @InjectModel(Site.name) private siteModel: Model<SiteDocument>,
  ) {}

  async onModuleInit() {
    try {
      // Drop legacy index if exists
      const indexes = await this.siteModel.collection.indexes();
      if (indexes.some((idx) => idx.name === 'code_1')) {
        await this.siteModel.collection.dropIndex('code_1');
        console.log('?? Dropped legacy code_1 index from sites collection');
      }
    } catch (err) {
      // ignore
    }

    console.log('?? Synchronizing Booran dealership sites in MongoDB...');
    // -----------------------------------------------------------------------
    // GPS coordinates for known physical sites.
    // Keyed by the slug produced from the dealership name (site_<slug>).
    // All South Morang rooftops share the same precinct at
    //   8 Wealthiland Drive, South Morang VIC 3082
    //   lat: -37.6544013, lng: 145.0816436
    // -----------------------------------------------------------------------
    const SITE_COORDS: Record<string, { latitude: number; longitude: number; location: string }> = {
      // -- South Morang per-brand physical rooftop addresses --
      site_south_morang_hyundai: { latitude: -37.6680,    longitude: 145.0740,    location: '2a Oleander Drive, South Morang VIC 3082' },
      site_south_morang_byd:     { latitude: -37.6544013, longitude: 145.0816436, location: '8 Wealthiland Drive, South Morang VIC 3082' },
      site_south_morang_kia:     { latitude: -37.6544013, longitude: 145.0816436, location: '8 Wealthiland Drive, South Morang VIC 3082' },
      site_south_morang_chery:   { latitude: -37.6511,    longitude: 145.0841,    location: '545 McDonalds Rd, South Morang VIC 3082' },
      site_south_morang_lepas:   { latitude: -37.6544013, longitude: 145.0816436, location: '8 Wealthiland Drive, South Morang VIC 3082' },
      // -- Cranbourne precinct (reference) -----------------------------------
      site_chery_cranbourne:   { latitude: -38.0992, longitude: 145.2813, location: 'Cranbourne, VIC 3977' },
      site_cranbourne_hyundai: { latitude: -38.0992, longitude: 145.2813, location: 'Cranbourne, VIC 3977' },
      site_cranbourne_geely:   { latitude: -38.0992, longitude: 145.2813, location: 'Cranbourne, VIC 3977' },
      site_cranbourne_kia:     { latitude: -38.0992, longitude: 145.2813, location: 'Cranbourne, VIC 3977' },
      site_cranbourne_mg:      { latitude: -38.0992, longitude: 145.2813, location: 'Cranbourne, VIC 3977' },
    };

    const rooftopDirectory = [
      ['Bayside Skoda', 'Cheltenham / Bayside', 'Neil'],
      ['Booran GMSV Cheltenham', 'Cheltenham / Bayside', 'Neil'],
      ['Chery Southland', 'Cheltenham / Bayside', 'Neil'],
      ['Southland Isuzu UTE', 'Cheltenham / Bayside', 'Neil'],
      ['Southland Kia', 'Cheltenham / Bayside', 'Neil'],
      ['Southland Lepas', 'Cheltenham / Bayside', 'Neil'],
      ['Chery Cranbourne', 'Cranbourne', 'Neil'],
      ['Cranbourne Hyundai', 'Cranbourne', 'Neil'],
      ['Berwick Hyundai', 'Berwick', 'Shane'],
      ['Berwick Lepas', 'Berwick', 'Shane'],
      ['Berwick MG', 'Berwick', 'Shane'],
      ['Chery Berwick', 'Berwick', 'Shane'],
      ['Cranbourne Geely', 'Cranbourne', 'Shane'],
      ['Cranbourne Kia', 'Cranbourne', 'Shane'],
      ['Cranbourne MG', 'Cranbourne', 'Shane'],
      ['Booran Suzuki', 'Dandenong', 'Shane'],
      ['Chery Dandenong', 'Dandenong', 'Shane'],
      ['Dandenong GWM', 'Dandenong', 'Shane'],
      ['Dandenong Hyundai', 'Dandenong', 'Shane'],
      ['Dandenong Jaecoo', 'Dandenong', 'Shane'],
      ['Dandenong Kia', 'Dandenong', 'Shane'],
      ['Dandenong Lepas', 'Dandenong', 'Shane'],
      ['Dandenong MG', 'Dandenong', 'Shane'],
      ['Dandenong Mitsubishi', 'Dandenong', 'Shane'],
      ['Dandenong Nissan', 'Dandenong', 'Shane'],
      ['Dandenong Xpeng', 'Dandenong', 'Shane'],
      ['GAC Dandenong', 'Dandenong', 'Shane'],
      ['Chery Frankston', 'Frankston', 'Shane'],
      ['Leongatha Ford', 'Gippsland', 'Shane'],
      ['Leongatha Kia', 'Gippsland', 'Shane'],
      ['Leongatha Toyota', 'Gippsland', 'Shane'],
      ['Wonthaggi Kia', 'Gippsland', 'Shane'],
      ['Wonthaggi Toyota', 'Gippsland', 'Shane'],
      ['South Morang BYD', 'South Morang', 'Anthony'],
      ['South Morang Chery', 'South Morang', 'Anthony'],
      ['South Morang Hyundai', 'South Morang', 'Anthony'],
      ['South Morang Kia', 'South Morang', 'Anthony'],
      ['South Morang Lepas', 'South Morang', 'Anthony'],
    ] as const;

    const defaultSites = rooftopDirectory.map(([dealership, region, operator]) => {
      const slug = dealership.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const siteId = `site_${slug}`;
      const coords = SITE_COORDS[siteId];
      return {
        id: siteId,
        code: slug.toUpperCase(),
        name: dealership,
        dealership,
        region,
        operator,
        // Use address-level location string when available, otherwise region label
        location: coords?.location ?? region,
        roPrefix: `${slug.toUpperCase()}-`,
        authorizedBrandIds: [],
        isActive: true,
        // Inject GPS pin when we know the physical address
        ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
        geofenceRadiusMeters: 200,
        geofenceEnabled: true,
      };
    });

    // Preserve legacy rooftops referenced by existing users and warranty cases.

    for (const site of defaultSites) {
      await this.siteModel.updateOne(
        { id: site.id },
        { $setOnInsert: site },
        { upsert: true },
      );
    }
    await this.ensureGwmBrandForDandenong();
    console.log(`?? Successfully synchronized ${defaultSites.length} dealership rooftops`);
  }

  async ensureGwmBrandForDandenong(): Promise<void> {
    // Preserve existing custom rooftop brand lists; do not replace them with seed defaults.
    await this.siteModel.updateMany(
      { id: { $in: ['site_dandenong_2027', 'site_dandenong_gwm'] } },
      { $addToSet: { authorizedBrandIds: 'brand_gwm' } },
    );
  }

  async assertMediaReferences(user: UserProfileDto, urls: (string | undefined)[]) {
    for (const url of urls) if (url) await assertMediaAccess(this.siteModel.db, user, url);
  }

  async findAll(siteIds?: string[]): Promise<Site[]> {
    return this.siteModel.find(siteIds === undefined ? {} : { id: { $in: siteIds } }).lean();
  }

  async findOne(id: string): Promise<Site> {
    const site = await this.siteModel.findOne({ id }).lean();
    if (!site) throw new NotFoundException(`Site with id ${id} not found`);
    return site;
  }

  async getAuthorizedBrands(id: string): Promise<{ authorizedBrandIds: string[] }> {
    const site = await this.siteModel.findOne({ id }, { authorizedBrandIds: 1, _id: 0 }).lean();
    if (!site) throw new NotFoundException(`Site with id ${id} not found`);
    return { authorizedBrandIds: site.authorizedBrandIds };
  }

  async create(dto: CreateSiteDto): Promise<Site> {
    const newSite = new this.siteModel({
      id: `site_${dto.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString().slice(-4)}`,
      code: dto.roPrefix.replace(/[^a-zA-Z0-9]/g, '').toUpperCase(),
      name: dto.name,
      dealership: dto.dealership ?? dto.name,
      region: dto.region ?? dto.location,
      operator: dto.operator ?? 'Unassigned',
      location: dto.location,
      roPrefix: dto.roPrefix,
      authorizedBrandIds: dto.authorizedBrandIds ?? [],
      isActive: true,
      latitude: dto.latitude,
      longitude: dto.longitude,
      geofenceRadiusMeters: dto.geofenceRadiusMeters ?? 200,
      geofenceEnabled: dto.geofenceEnabled ?? true,
    });
    return (await newSite.save()).toObject();
  }

  async update(id: string, dto: UpdateSiteDto): Promise<Site> {
    const updated = await this.siteModel
      .findOneAndUpdate({ id }, { $set: dto }, { returnDocument: 'after' })
      .lean();
    if (!updated) throw new NotFoundException(`Site with id ${id} not found`);
    return updated;
  }

  async updateBrands(id: string, dto: UpdateSiteBrandsDto): Promise<Site> {
    const updated = await this.siteModel
      .findOneAndUpdate(
        { id },
        { $set: { authorizedBrandIds: dto.authorizedBrandIds } },
        { returnDocument: 'after' },
      )
      .lean();
    if (!updated) throw new NotFoundException(`Site with id ${id} not found`);
    return updated;
  }

  async deactivate(id: string): Promise<{ message: string }> {
    const site = await this.siteModel.findOne({ id });
    if (!site) throw new NotFoundException(`Site with id ${id} not found`);
    await this.siteModel.updateOne({ id }, { $set: { isActive: false } });
    return { message: `Site ${id} deactivated` };
  }
}
