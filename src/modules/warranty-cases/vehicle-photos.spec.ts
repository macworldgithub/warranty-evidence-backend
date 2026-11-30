jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined, Prop: () => () => undefined, Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: jest.fn() }) },
}));
jest.mock('../brand-packs/brand-packs.service', () => ({ BrandPacksService: class {} }));
jest.mock('../../common/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../voice-to-tech/voice-to-tech.service', () => ({ VoiceToTechService: class {} }));
jest.mock('../sites/sites.service', () => ({ SitesService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { WarrantyCasesService } from './warranty-cases.service';
import { VEHICLE_PHOTO_CATEGORIES } from './vehicle-photos';
import { minimumEvidenceRules } from '../brand-packs/minimum-evidence';
import { CHERY_EVIDENCE_RULES } from '../brand-packs/chery-evidence-rules';

const uploaded = [...VEHICLE_PHOTO_CATEGORIES.filter(photo => photo.isMandatory).map(photo => ({
  ruleKey: photo.ruleKey, mediaType: 'image', storageUrl: '/uploads/' + photo.ruleKey + '.jpg',
})), { ruleKey: 'odometer_out_photo', mediaType: 'image', storageUrl: '/uploads/out.jpg' }];
function setup(evidenceItems: any[], chery = false) {
  const document: any = { roNumber: 'RO123', id: 'case', status: 'Uploading', concernType: 'BOTH', causalPartNumber: 'OEM-123', evidenceItems, flagHistory: [], checklistSummary: {}, markModified: jest.fn() };
  document.save = jest.fn().mockResolvedValue({ toObject: () => document });
  if (chery) document.brandId = 'brand_chery';
  const service = new WarrantyCasesService(
    { findOne: jest.fn().mockResolvedValue(document) } as never,
    { find: () => ({ lean: async () => [] }) } as never,
    { evaluateRules: async () => ({ resolvedRules: chery ? CHERY_EVIDENCE_RULES : [] }), findActiveByBrand: async () => ({ rules: CHERY_EVIDENCE_RULES }) } as never,
    { uploadFile: async (_buffer: Buffer, _mime: string, filename: string) => ({
      url: '/uploads/' + filename, oemFileName: filename,
    }) } as never, { sendNewTicketRaisedAlert: async () => undefined, sendNewTicketPushToAdmins: async () => undefined } as never, {} as never, {} as never,
  );
  return { service, document };
}
describe('defect photo uploads', () => {
  it.each([
    ['fault_closeup', 'FaultCloseup'],
    ['fault_location', 'FaultLocation'],
  ])('stores separate %s photos and updates only the photo with the same ID', async (ruleKey, descriptor) => {
    const { service, document } = setup([]);
    const file = { buffer: Buffer.from('photo'), mimetype: 'image/jpeg' } as Express.Multer.File;
    await service.uploadEvidence('case', file, ruleKey, 'First', undefined, undefined, 'photo-1');
    await service.uploadEvidence('case', file, ruleKey, 'Second', undefined, undefined, 'photo-2');
    await service.uploadEvidence('case', file, ruleKey, 'Retake', undefined, undefined, 'photo-1');

    expect(document.evidenceItems.map(({ id, name, storageUrl }) => ({ id, name, storageUrl }))).toEqual([
      { id: 'photo-1', name: 'Retake', storageUrl: `/uploads/RO123${descriptor}_photo-1.jpg` },
      { id: 'photo-2', name: 'Second', storageUrl: `/uploads/RO123${descriptor}_photo-2.jpg` },
    ]);
  });
});

describe('Chery evidence flow', () => {
  const complete = [
    ...uploaded.filter(item => !['vin_photo', 'odometer_photo'].includes(item.ruleKey)),
    ...minimumEvidenceRules(CHERY_EVIDENCE_RULES, { brandId: 'brand_chery', concernType: 'BOTH' }).map(rule => ({ ruleKey: rule.ruleKey, mediaType: rule.mediaType, storageUrl: '/uploads/' + rule.ruleKey, mimeTypeVerified: rule.ruleKey === 'technical_hotline_pdf' ? 'application/pdf' : undefined })),
  ];

  it.each(CHERY_EVIDENCE_RULES)('blocks missing Chery requirement $ruleKey at workshop and OEM submission', async rule => {
    const { service, document } = setup(complete.filter(item => item.ruleKey !== rule.ruleKey), true);
    await expect(service.submitFromWorkshop('case')).rejects.toThrow(minimumEvidenceRules(CHERY_EVIDENCE_RULES, { brandId: 'brand_chery', concernType: 'BOTH' }).find(item => item.ruleKey === rule.ruleKey)!.name);
    await expect(service.markSubmitted('case', {} as never)).rejects.toThrow(minimumEvidenceRules(CHERY_EVIDENCE_RULES, { brandId: 'brand_chery', concernType: 'BOTH' }).find(item => item.ruleKey === rule.ruleKey)!.name);
    expect(document.save).not.toHaveBeenCalled();
  });

  it('counts presentation photos once alongside the existing walkaround', async () => {
    const { service, document } = setup(complete, true);
    await service.submitFromWorkshop('case');
    expect(document.checklistSummary).toMatchObject({ totalMandatory: 28, completedMandatory: 28, isReadyForSubmission: true });
  });

  it('does not count local files or images in place of required documents', async () => {
    const { service } = setup(complete.map(item => item.ruleKey === 'customer_complaint' ? { ...item, mediaType: 'image' } : item), true);
    await expect(service.submitFromWorkshop('case')).rejects.toThrow('customer complaint');
    const local = setup(complete.map(item => item.ruleKey === 'customer_complaint' ? { ...item, storageUrl: 'blob:local' } : item), true);
    await expect(local.service.submitFromWorkshop('case')).rejects.toThrow('customer complaint');
  });

  it('uploads text descriptions under the template filename and keeps the ticket incomplete', async () => {
    const { service, document } = setup([], true);
    await service.uploadEvidence('case', { mimetype: 'text/plain', buffer: Buffer.from('Customer reports a rattle') } as Express.Multer.File, 'customer_complaint', 'Customer complaint');
    expect(document.evidenceItems[0]).toMatchObject({ mediaType: 'document', oemFileName: 'RO123_Complaint.txt' });
    expect(document.checklistSummary.isReadyForSubmission).toBe(false);
  });
});

describe('server vehicle photo completion gates', () => {
  it.each(VEHICLE_PHOTO_CATEGORIES.filter(photo => photo.isMandatory))('blocks workshop submission without $name', async photo => {
    const { service, document } = setup(uploaded.filter(item => item.ruleKey !== photo.ruleKey));
    await expect(service.submitFromWorkshop('case')).rejects.toThrow(photo.ruleKey === 'vin_photo' ? 'VIN Plate' : photo.ruleKey === 'odometer_photo' ? 'Odometer In' : photo.name);
    expect(document.save).not.toHaveBeenCalled();
    expect(document.status).toBe('Uploading');
  });
  it('rejects local file paths even if the client says the checklist is ready', async () => {
    const { service, document } = setup(uploaded.map(item => ({ ...item, storageUrl: 'file:///phone.jpg' })));
    document.checklistSummary.isReadyForSubmission = true;
    await expect(service.submitFromWorkshop('case')).rejects.toBeInstanceOf(BadRequestException);
    expect(document.save).not.toHaveBeenCalled();
  });
  it('allows the walkaround plus Odometer Out with no optional MODIFICATIONS photo', async () => {
    const { service, document } = setup(uploaded);
    const result = await service.submitFromWorkshop('case');
    expect(result.status).toBe('Awaiting Review');
    expect(document.checklistSummary).toMatchObject({ totalMandatory: 8, completedMandatory: 8, isReadyForSubmission: true });
  });
  it('blocks OEM completion for a historical incomplete record', async () => {
    const { service, document } = setup(uploaded.slice(1));
    await expect(service.markSubmitted('case', {} as never)).rejects.toThrow('FRONT');
    expect(document.save).not.toHaveBeenCalled();
  });
  it('preserves rejected-evidence blocking when all seven photos exist', async () => {
    // Separate fixture to verify that unresolved flags still block completion.
    const fixture = setup(uploaded);
    fixture.document.flagHistory = [{ evidenceRuleKey: 'vin_photo', reasonCode: 'BLURRY', instruction: 'Retake' }];
    await expect(fixture.service.submitFromWorkshop('case')).rejects.toThrow('reject reason');
    expect(fixture.document.save).not.toHaveBeenCalled();
  });
});


describe('Alex brand evidence submission and PDF provider gates', () => {
  function minimumCase(brandId = 'brand_kia', powertrain = 'ICE', submissionType: 'CLAIM' | 'PWA' = 'CLAIM') {
    const context = { brandId, powertrain, submissionType, concernType: 'VISUAL' as const, causalPartNumber: 'OEM-123' };
    const items = [...uploaded, ...minimumEvidenceRules([], context).filter(rule => rule.isMandatory).map(rule => ({
      ruleKey: rule.ruleKey, mediaType: rule.mediaType, storageUrl: '/uploads/' + rule.ruleKey,
      mimeTypeVerified: rule.ruleKey === 'technical_hotline_pdf' ? 'application/pdf' : undefined,
      uploadedByRole: 'TECHNICIAN',
    }))];
    const fixture = setup(items);
    Object.assign(fixture.document, context);
    return fixture;
  }

  it.each(['brand_chery', 'brand_kia', 'brand_isuzu', 'brand_isuzu_ute'])('%s blocks missing minimums at workshop and OEM submission', async brand => {
    for (const key of ['odometer_out_photo', 'technical_hotline_pdf', brand === 'brand_chery' ? 'failure_images' : 'fault_closeup']) {
      const { service, document } = minimumCase(brand);
      document.evidenceItems = document.evidenceItems.filter(item => item.ruleKey !== key);
      await expect(service.submitFromWorkshop('case')).rejects.toThrow();
      await expect(service.markSubmitted('case', {} as never)).rejects.toThrow();
      expect(document.save).not.toHaveBeenCalled();
    }
    const { service, document } = minimumCase(brand);
    document.causalPartNumber = '   ';
    await expect(service.submitFromWorkshop('case')).rejects.toThrow('Causal Part Number');
    await expect(service.markSubmitted('case', {} as never)).rejects.toThrow('Causal Part Number');
  });

  it('allows Chery PWA without outgoing odometer but blocks the completed claim', async () => {
    const { service, document } = minimumCase('brand_chery', 'ICE', 'PWA');
    document.evidenceItems = document.evidenceItems.filter(item => item.ruleKey !== 'odometer_out_photo');
    await service.submitFromWorkshop('case');
    document.submissionType = 'CLAIM';
    await expect(service.markSubmitted('case', {} as never)).rejects.toThrow('Odometer Out');
  });

  it('requires a technician-provided PDF for Kia EV at both submission stages', async () => {
    const { service, document } = minimumCase('brand_kia', 'EV');
    document.evidenceItems.find(item => item.ruleKey === 'technical_hotline_pdf').uploadedByRole = 'CLERK';
    await expect(service.submitFromWorkshop('case')).rejects.toThrow('Technical Hotline PDF');
    await expect(service.markSubmitted('case', {} as never)).rejects.toThrow('Technical Hotline PDF');
  });

  it.each(['ICE', 'Hybrid'])('allows a clerk-provided PDF for Kia %s', async powertrain => {
    const { service, document } = minimumCase('brand_kia', powertrain);
    document.evidenceItems.find(item => item.ruleKey === 'technical_hotline_pdf').uploadedByRole = 'CLERK';
    await expect(service.submitFromWorkshop('case')).resolves.toMatchObject({ status: 'Awaiting Review' });
  });

  it('does not accept a forged PDF reference or client-supplied provider information', async () => {
    const { service, document } = minimumCase();
    const pdf = document.evidenceItems.find(item => item.ruleKey === 'technical_hotline_pdf');
    delete pdf.mimeTypeVerified;
    await expect(service.submitFromWorkshop('case')).rejects.toThrow('Technical Hotline PDF');
    await expect(service.addEvidence('case', { ruleKey: 'technical_hotline_pdf', mediaType: 'document', storageUrl: '/uploads/fake.pdf', name: 'Hotline', uploadedByRole: 'TECHNICIAN' } as never)).rejects.toThrow('Upload the Hotline PDF file');
  });

  it('validates PDF bytes and records the authenticated provider', async () => {
    const { service, document } = minimumCase('brand_kia', 'EV');
    const tech = { id: 'tech-123', role: 'TECHNICIAN' };
    const valid = { mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nScanned Hotline') } as Express.Multer.File;
    await expect(service.uploadEvidence('case', { ...valid, buffer: Buffer.from('not PDF') }, 'technical_hotline_pdf', 'Hotline', undefined, undefined, undefined, tech)).rejects.toThrow('valid PDF');
    await expect(service.uploadEvidence('case', valid, 'technical_hotline_pdf', 'Hotline', undefined, undefined, undefined, { id: 'clerk', role: 'CLERK' })).rejects.toThrow('technician');
    await service.uploadEvidence('case', valid, 'technical_hotline_pdf', 'Hotline', undefined, undefined, undefined, tech);
    expect(document.evidenceItems.find(item => item.ruleKey === 'technical_hotline_pdf')).toMatchObject({ mimeTypeVerified: 'application/pdf', uploadedByRole: 'TECHNICIAN', uploadedByUserId: 'tech-123' });
  });
});
