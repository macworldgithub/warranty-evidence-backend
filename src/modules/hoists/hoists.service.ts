import { randomUUID } from 'crypto';
import { Injectable, NotFoundException, OnModuleInit, BadRequestException, ConflictException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Hoist, HoistDocument } from '../../schemas/hoist.schema';
import { HoistInspection, HoistInspectionDocument } from '../../schemas/hoist-inspection.schema';

export interface SubmitInspectionDto {
  hoistId: string;
  inspectorId: string;
  inspectorName: string;
  inspectorRole?: string;
  shiftDate?: string;
  shiftType?: 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'DAILY';
  status: 'PASS' | 'FAULT_IDENTIFIED' | 'TAGGED_OUT';
  checklistItems: Array<{
    itemId: string;
    title: string;
    status: 'PASS' | 'FAULT' | 'NA';
    notes?: string;
    photoUrl?: string;
  }>;
  faultNotes?: string;
  faultSeverity?: 'NONE' | 'MINOR' | 'MODERATE' | 'CRITICAL';
  photos?: string[];
  lockoutTagoutApplied?: boolean;
  correctiveActionRequired?: boolean;
  managerNotes?: string;
}

export interface UpdateHoistDto {
  name?: string;
  brand?: string;
  capacityKg?: number;
  type?: string;
  status?: 'OPERATIONAL' | 'FAULT_IDENTIFIED' | 'OUT_OF_SERVICE';
  lockoutTagoutActive?: boolean;
  activeFaultNotes?: string;
  isActive?: boolean;
}

@Injectable()
export class HoistsService implements OnModuleInit {
  constructor(
    @InjectModel(Hoist.name) private hoistModel: Model<HoistDocument>,
    @InjectModel(HoistInspection.name) private inspectionModel: Model<HoistInspectionDocument>,
  ) {}

  async onModuleInit() {
    await this.seedDefaultHoists();
  }

  static readonly southlandSiteIds = [
    'site_chery_southland', 'site_southland_isuzu_ute', 'site_southland_kia', 'site_southland_lepas',
  ];

  /**
   * Workshops whose hoist counts were supplied by the sites (Dev Update, 1 Dec 2026).
   * Brand, type and capacity were not supplied, so they stay empty until a site records them.
   * Hoists in a shared workshop are visible to every site listed in siteIds.
   */
  static readonly siteWorkshops = [
    { prefix: 'hoist_cranbourne_hyundai', facility: 'cranbourne_hyundai', facilityName: 'Cranbourne Hyundai Workshop', count: 16,
      siteIds: ['site_cranbourne_hyundai'] },
    // Shared by the Cranbourne multi-brand rooftops. Mitsubishi and GM have no Cranbourne site yet;
    // add their site IDs here once those sites exist.
    { prefix: 'hoist_cranbourne_multi', facility: 'cranbourne_multi', facilityName: 'Cranbourne Multi-brand Workshop', count: 12,
      siteIds: ['site_cranbourne_kia', 'site_cranbourne_mg', 'site_cranbourne_geely'] },
    { prefix: 'hoist_dandenong_nissan', facility: 'dandenong_nissan', facilityName: 'Dandenong Nissan Workshop', count: 11,
      siteIds: ['site_dandenong_nissan'] },
    { prefix: 'hoist_frankston_chery', facility: 'frankston_chery', facilityName: 'Frankston Chery Workshop', count: 3,
      siteIds: ['site_chery_frankston'] },
  ];

  async seedDefaultHoists() {
    const hoistsToSeed: any[] = [];

    // 11 Hoists for Facility 1: Hyundai / Chery Workshop
    for (let i = 1; i <= 11; i++) {
      let type = '2-Post Clearfloor (4.5T)';
      let capacity = 4500;
      if (i === 6) {
        type = '4-Post Wheel Alignment (5.0T)';
        capacity = 5000;
      } else if (i === 11) {
        type = 'EV High-Voltage Drop Lift (4.5T)';
        capacity = 4500;
      } else if (i === 10) {
        type = 'Scissor Alignment Lift (4.0T)';
        capacity = 4000;
      }

      hoistsToSeed.push({
        id: `hoist_sm_hc_${String(i).padStart(2, '0')}`,
        hoistNumber: i,
        name: `Hoist ${i}`,
        facility: 'hyundai_chery',
        facilityName: 'Hyundai & Chery Workshop',
        siteId: 'site_south_morang_hyundai',
        brand: 'Hyundai / Chery',
        capacityKg: capacity,
        type,
        status: 'OPERATIONAL',
        lockoutTagoutActive: false,
        isActive: true,
      });
    }

    // 11 Hoists for Facility 2: BYD / Kia Workshop
    for (let i = 1; i <= 11; i++) {
      let type = '2-Post Clearfloor (4.5T)';
      let capacity = 4500;
      if (i === 4 || i === 8) {
        type = 'EV Heavy-Duty Lift (5.0T)';
        capacity = 5000;
      } else if (i === 7) {
        type = '4-Post Wheel Alignment (5.5T)';
        capacity = 5500;
      } else if (i === 12) {
        type = 'Scissor Underbody Platform (3.5T)';
        capacity = 3500;
      }

      hoistsToSeed.push({
        id: `hoist_sm_bk_${String(i).padStart(2, '0')}`,
        hoistNumber: i,
        name: `Hoist ${i}`,
        facility: 'byd_kia',
        facilityName: 'BYD & Kia Workshop',
        siteId: 'site_south_morang_byd',
        brand: 'BYD / Kia',
        capacityKg: capacity,
        type,
        status: 'OPERATIONAL',
        lockoutTagoutActive: false,
        isActive: true,
      });
    }

    const southlandAreas = [
      { code: 'mw', name: 'Main Workshop', count: 22 },
      { code: 'hy', name: 'Holding Yard', count: 3 },
      { code: 'ur', name: 'Used Car Reco', count: 5 },
    ];
    // Southland is one workshop shared by all four Southland rooftops.
    let southlandNumber = 0;
    for (const area of southlandAreas) {
      for (let bay = 1; bay <= area.count; bay++) {
        const id = 'hoist_sl_' + area.code + '_' + String(bay).padStart(2, '0');
        await this.hoistModel.updateOne({ id }, {
          $set: { siteIds: HoistsService.southlandSiteIds },
          $setOnInsert: {
            id, hoistNumber: ++southlandNumber, name: area.name + ' Hoist ' + bay,
            facility: 'southland', facilityName: area.name, siteId: HoistsService.southlandSiteIds[0],
            brand: '', type: '', capacityKg: null,
            status: 'OPERATIONAL', isActive: true, lockoutTagoutActive: false,
          },
        }, { upsert: true });
      }
    }

    for (let number = 1; number <= 11; number++) {
      hoistsToSeed.push({
        id: `hoist_dandenong_gwm_${String(number).padStart(2, '0')}`,
        hoistNumber: number,
        name: `Hoist ${number}`,
        facility: 'dandenong_gwm',
        facilityName: 'Dandenong GWM',
        siteId: 'site_dandenong_gwm',
        brand: '',
        type: '',
        capacityKg: null,
        status: 'OPERATIONAL',
        lockoutTagoutActive: false,
        isActive: true,
      });
    }

    for (const workshop of HoistsService.siteWorkshops) {
      for (let number = 1; number <= workshop.count; number++) {
        hoistsToSeed.push({
          id: `${workshop.prefix}_${String(number).padStart(2, '0')}`,
          hoistNumber: number,
          name: `Hoist ${number}`,
          facility: workshop.facility,
          facilityName: workshop.facilityName,
          siteId: workshop.siteIds[0],
          siteIds: workshop.siteIds,
          brand: '',
          type: '',
          capacityKg: null,
          status: 'OPERATIONAL',
          lockoutTagoutActive: false,
          isActive: true,
        });
      }
    }

    for (const h of hoistsToSeed) {
      const { name, siteIds, ...initialFields } = h;
      await this.hoistModel.updateOne(
        { id: h.id },
        // Sharing (siteIds) is kept in sync on every start so adding a site later applies to existing hoists.
        { $set: { name, siteIds: siteIds || [h.siteId] }, $setOnInsert: initialFields },
        { upsert: true },
      );
    }
    // Retire the old twelfth bay without removing its inspection history.
    await this.hoistModel.updateOne({ id: 'hoist_sm_bk_12' }, { $set: { isActive: false } });

    // Earlier seeds stored the placeholder "Unrecorded"; clear it so screens show nothing rather than a fake value.
    await this.hoistModel.updateMany({ brand: 'Unrecorded' }, { $set: { brand: '' } });
    await this.hoistModel.updateMany({ type: 'Unrecorded' }, { $set: { type: '' } });

    // Let every site sharing a workshop see that workshop's existing inspection history.
    const shared = [
      { ids: southlandAreas.flatMap(area => Array.from({ length: area.count }, (_, i) => `hoist_sl_${area.code}_${String(i + 1).padStart(2, '0')}`)), siteIds: HoistsService.southlandSiteIds },
      ...HoistsService.siteWorkshops.filter(w => w.siteIds.length > 1).map(w => ({
        ids: Array.from({ length: w.count }, (_, i) => `${w.prefix}_${String(i + 1).padStart(2, '0')}`), siteIds: w.siteIds,
      })),
    ];
    for (const group of shared) {
      await this.inspectionModel.updateMany({ hoistId: { $in: group.ids } }, { $set: { siteIds: group.siteIds } });
    }
  }

  private activeHoistFilter() {
    // Every active, numbered hoist counts; workshops are no longer capped at 11 bays.
    return { isActive: true, hoistNumber: { $gte: 1 } };
  }

  /** Matches records owned by, or shared with, any of the given sites. */
  private siteFilter(siteIds: string[]) {
    return { $or: [{ siteId: { $in: siteIds } }, { siteIds: { $in: siteIds } }] };
  }

  async findAll(facility?: string, siteId?: string, siteIds?: string[]): Promise<Hoist[]> {
    const filter: any = this.activeHoistFilter();
    if (facility && facility !== 'all') {
      filter.facility = facility;
    }
    const scope = siteIds !== undefined ? siteIds : siteId ? [siteId] : undefined;
    if (scope) Object.assign(filter, this.siteFilter(scope));
    return this.hoistModel.find(filter).sort({ facility: 1, hoistNumber: 1, facilityName: 1 }).lean();
  }

  async findOne(id: string): Promise<Hoist> {
    const hoist = await this.hoistModel.findOne({ id }).lean();
    if (!hoist) {
      throw new NotFoundException(`Hoist with id ${id} not found`);
    }
    return hoist;
  }

  async getSummary(facility?: string, siteIds?: string[]) {
    const filter: any = this.activeHoistFilter();
    if (facility && facility !== 'all') {
      filter.facility = facility;
    }

    if (siteIds !== undefined) Object.assign(filter, this.siteFilter(siteIds));
    const hoists = await this.hoistModel.find(filter).lean();
    const today = new Date().toISOString().slice(0, 10);

    let operational = 0;
    let faultIdentified = 0;
    let outOfService = 0;
    let inspectedToday = 0;
    let pendingToday = 0;

    for (const h of hoists) {
      if (h.status === 'OUT_OF_SERVICE' || h.lockoutTagoutActive) {
        outOfService++;
      } else if (h.status === 'FAULT_IDENTIFIED') {
        faultIdentified++;
      } else {
        operational++;
      }

      const isCheckedToday = h.lastInspectionDate &&
        new Date(h.lastInspectionDate).toISOString().slice(0, 10) === today;

      if (isCheckedToday) {
        inspectedToday++;
      } else {
        pendingToday++;
      }
    }

    return {
      totalHoists: hoists.length,
      inspectedToday,
      pendingToday,
      operational,
      faultIdentified,
      outOfService,
      todayDate: today,
    };
  }

  async submitInspection(dto: SubmitInspectionDto): Promise<HoistInspection> {
    const hoist = await this.hoistModel.findOne({ id: dto.hoistId });
    if (!hoist) {
      throw new NotFoundException(`Hoist ${dto.hoistId} not found`);
    }

    const shiftDate = dto.shiftDate || new Date().toISOString().slice(0, 10);
    const inspId = `insp_${dto.hoistId}_${Date.now()}`;

    const inspection = new this.inspectionModel({
      id: inspId,
      hoistId: hoist.id,
      hoistNumber: hoist.hoistNumber,
      facility: hoist.facility,
      siteId: hoist.siteId,
      siteIds: hoist.siteIds?.length ? hoist.siteIds : [hoist.siteId],
      inspectorId: dto.inspectorId,
      inspectorName: dto.inspectorName,
      inspectorRole: dto.inspectorRole || 'TECHNICIAN',
      shiftDate,
      shiftType: dto.shiftType || 'DAILY',
      status: dto.status,
      checklistItems: dto.checklistItems || [],
      faultNotes: dto.faultNotes,
      faultSeverity: dto.faultSeverity || (dto.status === 'PASS' ? 'NONE' : 'MINOR'),
      photos: dto.photos || [],
      lockoutTagoutApplied: dto.lockoutTagoutApplied || false,
      correctiveActionRequired: dto.correctiveActionRequired || dto.status !== 'PASS',
      managerNotes: dto.managerNotes,
      signedAt: new Date(),
    });

    const saved = await inspection.save();

    // Determine new hoist status
    let newStatus: 'OPERATIONAL' | 'FAULT_IDENTIFIED' | 'OUT_OF_SERVICE' = 'OPERATIONAL';
    if (dto.status === 'TAGGED_OUT' || dto.lockoutTagoutApplied || dto.faultSeverity === 'CRITICAL') {
      newStatus = 'OUT_OF_SERVICE';
    } else if (dto.status === 'FAULT_IDENTIFIED') {
      newStatus = 'FAULT_IDENTIFIED';
    }

    await this.hoistModel.updateOne(
      { id: hoist.id },
      {
        $set: {
          status: newStatus,
          lastInspectionDate: new Date(),
          lastInspectionStatus: dto.status,
          lastInspectedBy: dto.inspectorId,
          lastInspectedByName: dto.inspectorName,
          activeFaultNotes: dto.faultNotes || (dto.status === 'PASS' ? '' : hoist.activeFaultNotes),
          lockoutTagoutActive: dto.lockoutTagoutApplied || false,
        },
      },
    );

    return saved.toObject();
  }

  async assign(id: string, dto: { jobNumber?: string; vehicleRego?: string }, staffId: string) {
    const jobNumber = dto.jobNumber?.trim();
    const vehicleRego = dto.vehicleRego?.trim().toUpperCase();
    if (!jobNumber && !vehicleRego) throw new BadRequestException('Enter a job / RO number or vehicle registration.');
    const assigned = await this.hoistModel.findOneAndUpdate({
      id, ...this.activeHoistFilter(), status: 'OPERATIONAL',
      lockoutTagoutActive: { $ne: true }, assignment: null,
    }, { $set: { assignment: { id: randomUUID(), jobNumber, vehicleRego, assignedBy: staffId, assignedAt: new Date().toISOString() } } }, { returnDocument: 'after' }).lean();
    if (!assigned) throw new ConflictException('This hoist is occupied, inactive or unavailable. Refresh and choose an operational hoist.');
    return assigned;
  }

  async release(id: string, assignmentId: string) {
    const released = await this.hoistModel.findOneAndUpdate({ id, 'assignment.id': assignmentId },
      { $unset: { assignment: '' } }, { returnDocument: 'after' }).lean();
    if (!released) throw new ConflictException('The hoist assignment changed. Refresh before releasing it.');
    return released;
  }

  async getInspections(hoistId?: string, facility?: string, shiftDate?: string, limit: number = 50, siteIds?: string[]): Promise<HoistInspection[]> {
    const filter: any = {};
    if (siteIds !== undefined) Object.assign(filter, this.siteFilter(siteIds));
    if (hoistId) filter.hoistId = hoistId;
    if (facility && facility !== 'all') filter.facility = facility;
    if (shiftDate) filter.shiftDate = shiftDate;

    return this.inspectionModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  }

  async updateHoist(id: string, dto: UpdateHoistDto): Promise<Hoist> {
    // Only editable configuration fields may be persisted; never accept siteId,
    // assignment, identity or inspection provenance from a forged request.
    const allowed = ['name', 'brand', 'capacityKg', 'type', 'status', 'lockoutTagoutActive', 'activeFaultNotes', 'isActive'];
    const updates = Object.fromEntries(Object.entries(dto).filter(([key]) => allowed.includes(key)));
    const updated = await this.hoistModel
      .findOneAndUpdate({ id }, { $set: updates }, { returnDocument: 'after' })
      .lean();
    if (!updated) {
      throw new NotFoundException(`Hoist with id ${id} not found`);
    }
    return updated;
  }
}
