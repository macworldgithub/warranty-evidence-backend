import { MediaModule } from './modules/media/media.module';
import { VehicleInspectionsModule } from './modules/vehicle-inspections/vehicle-inspections.module';
import { EvidenceAiModule } from './modules/evidence-ai/evidence-ai.module';
import * as dns from 'dns';
try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch (_e) {}

import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { StorageModule } from './common/storage/storage.module';
import { SitesModule } from './modules/sites/sites.module';
import { BrandsModule } from './modules/brands/brands.module';
import { BrandPacksModule } from './modules/brand-packs/brand-packs.module';
import { WarrantyCasesModule } from './modules/warranty-cases/warranty-cases.module';
import { AuthModule } from './modules/auth/auth.module';
import { VehicleModule } from './modules/vehicle/vehicle.module';
import { VoiceToTechModule } from './modules/voice-to-tech/voice-to-tech.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { SubmissionPackModule } from './modules/submission-pack/submission-pack.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { LoanAgreementsModule } from './modules/loan-agreements/loan-agreements.module';
import { GeofenceModule } from './modules/geofence/geofence.module';
import { TestDrivesModule } from './modules/test-drives/test-drives.module';
import { LegalDocumentsModule } from './modules/legal-documents/legal-documents.module';
import { HoistsModule } from './modules/hoists/hoists.module';
import { BulletinsModule } from './modules/bulletins/bulletins.module';
import { HistoricalArchiveModule } from './modules/historical-archive/historical-archive.module';
import { InvitationsModule } from './modules/invitations/invitations.module';
import { TdlModule } from './modules/tdl/tdl.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => {
        const uri = configService.get<string>('MONGODB_URI');
        return {
          uri,
          serverSelectionTimeoutMS: 5000,
          connectionFactory: (connection) => {
            connection.on('connected', () => {
              console.log('🍃 MongoDB Atlas Connected Successfully');
            });
            connection.on('error', (err: any) => {
              console.error('🍃 MongoDB Connection Error:', err);
            });
            return connection;
          },
        };
      },
      inject: [ConfigService],
    }),
    SitesModule,
    MediaModule,
    BrandsModule,
    BrandPacksModule,
    WarrantyCasesModule,
    AuthModule,
    VehicleModule,
    VoiceToTechModule,
    NotificationsModule,
    SubmissionPackModule,
    DashboardModule,
    StorageModule,
    EvidenceAiModule,
    VehicleInspectionsModule,
    LoanAgreementsModule,
    GeofenceModule,
    TestDrivesModule,
    LegalDocumentsModule,
    HoistsModule,
    BulletinsModule,
    HistoricalArchiveModule,
    InvitationsModule,
    TdlModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
