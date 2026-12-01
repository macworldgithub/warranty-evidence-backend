jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  InjectConnection: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
jest.mock('../../common/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../brand-packs/brand-packs.service', () => {
  const actual = jest.requireActual('../brand-packs/brand-packs.service');
  return actual;
});
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../voice-to-tech/voice-to-tech.service', () => ({ VoiceToTechService: class {} }));
jest.mock('../sites/sites.service', () => ({ SitesService: class {} }));

import { ValidationPipe } from '@nestjs/common';
import { FaultCategory } from '../../common/enums';
import { GWM_EVIDENCE_RULES } from '../brand-packs/brand-packs.service';
import { PdfSummaryService } from '../submission-pack/pdf-summary.service';
import { VehicleInspectionsController } from '../vehicle-inspections/vehicle-inspections.controller';
import { VEHICLE_INSPECTION_PHOTO_CATEGORIES, VEHICLE_PHOTO_CATEGORIES } from './vehicle-photos';
import { CreateWarrantyCaseDto, WarrantyCasesService } from './warranty-cases.service';

const GWM_FAULT_CATEGORIES = [
  'Engine / Performance',
  'Leaks / Fluids / Exhaust',
  'Transmission / Driveline / 4WD',
  'Brakes',
  'Steering / Suspension / Wheels & Tyres',
  'Body / Exterior / Interior',
  'Electrical / Battery / Charging',
  'A/C / Heating / Ventilation',
  'Safety / Security / Lighting',
  'Accessories / Controls / Other',
] as const;

describe('GWM Dandenong & Vehicle Inspection requirements', () => {
  it('orders Vehicle Inspection Platform photos with Back Seat and Front Seat before Odometer', () => {
    expect(VEHICLE_INSPECTION_PHOTO_CATEGORIES.map((c) => c.name)).toEqual([
      'FRONT',
      'LEFT SIDE, INCLUDING WHEELS',
      'REAR',
      'RIGHT SIDE, INCLUDING WHEELS',
      'BACK SEAT',
      'FRONT SEAT',
      'ODOMETER, CLUSTER & WARNING LIGHTS',
    ]);
    expect(VEHICLE_INSPECTION_PHOTO_CATEGORIES.map((c) => c.ruleKey)).toEqual([
      'front_vehicle_photo',
      'passenger_side_photo',
      'rear_vehicle_photo',
      'driver_side_photo',
      'back_seat_photo',
      'front_seat_photo',
      'odometer_photo',
    ]);
  });

  it('orders Warranty / GWM claim photos with Modifications optional at the end', () => {
    expect(VEHICLE_PHOTO_CATEGORIES.map((c) => ({ name: c.name, isMandatory: c.isMandatory }))).toEqual([
      { name: 'FRONT', isMandatory: true },
      { name: 'ENGINE', isMandatory: true },
      { name: 'LEFT SIDE', isMandatory: true },
      { name: 'REAR', isMandatory: true },
      { name: 'RIGHT SIDE', isMandatory: true },
      { name: 'VIN PLATE', isMandatory: true },
      { name: 'ODOMETER & CLUSTER', isMandatory: true },
      { name: 'MODIFICATIONS', isMandatory: false },
    ]);
    expect(GWM_EVIDENCE_RULES.slice(0, 8).map((r) => ({ name: r.name, isMandatory: r.isMandatory }))).toEqual([
      { name: 'Front', isMandatory: true },
      { name: 'Engine', isMandatory: true },
      { name: 'Left Side', isMandatory: true },
      { name: 'Rear', isMandatory: true },
      { name: 'Right Side', isMandatory: true },
      { name: 'VIN Plate', isMandatory: true },
      { name: 'Odometer & Cluster', isMandatory: true },
      { name: 'Modifications', isMandatory: false },
    ]);
  });

  it('enforces the 7 Vehicle Inspection photos including Back Seat and Front Seat on completion', async () => {
    const record: any = { id: 'insp-1', siteId: 'site_dandenong_gwm', vin: 'LGWFF6A50RH000001', createdBy: 'tech-1', inspection: { status: 'IN_PROGRESS' } };
    const collection = {
      findOne: jest.fn(async () => record),
      updateOne: jest.fn(async () => ({ matchedCount: 1 })),
    };
    const db = { collection: jest.fn(() => collection) };
    const auth = { resolveUserFromAuthorization: async () => ({ id: 'tech-1', name: 'Tech', role: 'TECHNICIAN', authorizedSiteIds: ['site_dandenong_gwm'] }) };
    const storage = { uploadFile: jest.fn(async () => ({ url: '/uploads/insp/photo.jpg' })) };
    const controller = new VehicleInspectionsController(db as never, auth as never, storage as never);

    const upload = await controller.uploadPhoto(
      { id: 'insp-1', vin: 'LGWFF6A50RH000001', siteId: 'site_dandenong_gwm', ruleKey: 'back_seat_photo', photoId: 'p1' },
      { buffer: Buffer.from('jpg'), mimetype: 'image/jpeg' } as Express.Multer.File,
      'Bearer ok',
    );
    expect(upload.storageUrl).toBe('/uploads/insp/photo.jpg');

    const incompleteItems = VEHICLE_INSPECTION_PHOTO_CATEGORIES
      .filter((c) => c.ruleKey !== 'front_seat_photo')
      .map((c) => ({ ruleKey: c.ruleKey, mediaType: 'image', storageUrl: `/uploads/insp/${c.ruleKey}.jpg` }));
    await expect(controller.save({
      id: 'insp-1',
      vin: 'LGWFF6A50RH000001',
      siteId: 'site_dandenong_gwm',
      inspection: { captureMode: 'quick', status: 'COMPLETE', evidenceItems: incompleteItems },
    }, 'Bearer ok')).rejects.toThrow('FRONT SEAT');
  });

  it('accepts all 10 consolidated fault categories in CreateWarrantyCaseDto validation', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    for (const category of GWM_FAULT_CATEGORIES) {
      expect(Object.values(FaultCategory)).toContain(category);
      const parsed = await pipe.transform({
        siteId: 'site_dandenong_gwm',
        brandId: 'brand_gwm',
        roNumber: 'GWM-1001',
        vin: 'LGWFF6A50RH000001',
        odometer: 12000,
        make: 'GWM',
        model: 'Haval H6',
        year: 2025,
        powertrain: 'Hybrid',
        technicianId: 'tech-1',
        technicianName: 'Linda Clarke',
        concernTitle: 'Turbo lag on acceleration',
        faultCategory: category,
        partReplaced: false,
        noiseFault: false,
        diagnosticsAvailable: true,
        repairStage: 'During repair',
        technicianNotes: {
          concern: 'Customer reports hesitation under load',
          cause: 'Boost pressure sensor drift',
          correction: 'Replaced sensor and cleared codes',
        },
      }, { type: 'body', metatype: CreateWarrantyCaseDto });
      expect(parsed.faultCategory).toBe(category);
      expect(parsed.technicianNotes).toEqual({
        concern: 'Customer reports hesitation under load',
        cause: 'Boost pressure sensor drift',
        correction: 'Replaced sensor and cleared codes',
      });
    }
  });

  it('saves, updates, and exports Three Cs technicianNotes on warranty cases', async () => {
    const savedDocs: any[] = [];
    const storedDoc: any = {
      id: 'CASE-1',
      siteId: 'site_dandenong_gwm',
      brandId: 'brand_gwm',
      status: 'Uploading',
      evidenceItems: [],
      checklistSummary: { totalMandatory: 7, completedMandatory: 0, isReadyForSubmission: false },
      set: jest.fn((key: string, value: any) => { storedDoc[key] = value; }),
      markModified: jest.fn(),
      save: jest.fn(async () => ({ toObject: () => storedDoc })),
    };
    const caseModel: any = jest.fn((data: any) => ({
      save: async () => { savedDocs.push(data); return { toObject: () => data }; },
    }));
    caseModel.findOne = jest.fn(async () => storedDoc);
    const service = new WarrantyCasesService(
      caseModel,
      { findOne: () => ({ lean: async () => ({ id: 'tech-1', role: 'TECHNICIAN', authorizedSiteIds: ['site_dandenong_gwm'] }) }) } as never,
      { evaluateRules: async () => ({ resolvedRules: [], optionalCount: 1 }) } as never,
      {} as never, {} as never, { findOne: async () => ({ name: 'Dandenong GWM' }) } as never, {} as never,
    );

    const created = await service.create({
      siteId: 'site_dandenong_gwm',
      brandId: 'brand_gwm',
      roNumber: 'GWM-1002',
      vin: 'LGWFF6A50RH000001',
      odometer: 5000,
      make: 'GWM',
      model: 'Tank 300',
      year: 2025,
      powertrain: 'ICE' as any,
      technicianId: 'tech-1',
      technicianName: 'Tech',
      concernTitle: 'Brake squeal',
      faultCategory: FaultCategory.BRAKES,
      partReplaced: false,
      noiseFault: true,
      diagnosticsAvailable: false,
      repairStage: 'Repair complete' as any,
      technicianNotes: { concern: 'Squeal on braking', cause: 'Glazed pads', correction: 'Replaced pads' },
    }, 'TECHNICIAN', 'tech-1');
    expect(created.technicianNotes).toEqual({
      concern: 'Squeal on braking',
      cause: 'Glazed pads',
      correction: 'Replaced pads',
    });

    const updated = await service.update('CASE-1', {
      technicianNotes: { concern: 'Updated concern', cause: 'Updated cause', correction: 'Updated correction' },
    });
    expect(updated.technicianNotes).toEqual({
      concern: 'Updated concern',
      cause: 'Updated cause',
      correction: 'Updated correction',
    });

    const pdf = await new PdfSummaryService().generateCaseSummaryPdf({
      ...created,
      id: 'CASE-1',
      roNumber: 'GWM-1002',
    });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('does not require custom brand-pack video rules for Visual concerns and transitions Uploading cases to Awaiting Review', async () => {
    const customRules = [
      { id: 'c1', ruleKey: 'regen_braking_sweep', name: 'Regenerative Braking Deceleration Audio Video', mediaType: 'video', tier: 2, isMandatory: true },
      { id: 'c2', ruleKey: 'steering_column_knock_audio_video', name: 'Steering Column Knock Audio Video', mediaType: 'video', tier: 2, isMandatory: true },
    ];
    const mandatoryItems = VEHICLE_PHOTO_CATEGORIES.filter((c) => c.isMandatory).map((c) => ({
      ruleKey: c.ruleKey, mediaType: 'image', storageUrl: `/uploads/${c.ruleKey}.jpg`,
    }));
    const doc: any = {
      id: 'CASE-VIS-1',
      siteId: 'site_dandenong_gwm',
      brandId: 'brand_chery',
      submissionType: 'PWA',
      concernType: 'VISUAL',
      causalPartNumber: 'PART-1',
      status: 'Uploading',
      flagHistory: [],
      checklistSummary: { totalMandatory: 19, completedMandatory: 17, isReadyForSubmission: false },
      evidenceItems: [
        ...mandatoryItems,
        { ruleKey: 'technical_hotline_pdf', mediaType: 'document', mimeTypeVerified: 'application/pdf', storageUrl: '/uploads/hotline.pdf' },
        { ruleKey: 'failure_images', mediaType: 'image', storageUrl: '/uploads/defect.jpg' },
        { ruleKey: 'part_barcode', mediaType: 'image', storageUrl: '/uploads/part.jpg' },
      ],
      markModified: jest.fn(),
      save: jest.fn(async () => ({ toObject: () => doc })),
    };
    const caseModel: any = { findOne: jest.fn(async () => doc) };
    const service = new WarrantyCasesService(
      caseModel,
      { findOne: () => ({ lean: async () => null }) } as never,
      { evaluateRules: async () => ({ resolvedRules: customRules, optionalCount: 0 }) } as never,
      {} as never, {} as never, {} as never, {} as never,
    );

    const checklist = await service.evidenceRequirements('CASE-VIS-1');
    expect(checklist.missingRules).toEqual([]);
    expect(doc.status).toBe('Awaiting Review');
    expect(doc.checklistSummary.isReadyForSubmission).toBe(true);
  });
});
