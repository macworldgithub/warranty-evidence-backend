import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Headers, Injectable, Module, NotFoundException, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { FileInterceptor } from '@nestjs/platform-express';
import { Connection } from 'mongoose';
import { AuthModule } from '../auth/auth.module';
import { AuthService, UserProfileDto } from '../auth/auth.service';
import { siteScope } from '../../common/site-access';
import { parseTdlCsv, suggestedSiteName, TDL_COLUMNS, tdlKind, TdlKind, TdlRow } from './tdl-csv';

type Snapshot = { kind: TdlKind; rows: TdlRow[]; mapping: Record<string, string>; sourceAsOf: string; importedAt: string; importedBy: string };
function rowSite(snapshot: Snapshot | null | undefined, row: Pick<TdlRow, 'department'>): string {
  const mapping = snapshot?.mapping;
  const value = mapping && Object.prototype.hasOwnProperty.call(mapping, row.department) ? mapping[row.department] : '';
  return typeof value === 'string' ? value : '';
}

@Injectable()
export class TdlService {
  constructor(@InjectConnection() private readonly db: Connection) {}
  private collection() { return this.db.collection<Snapshot>('tdl_snapshots'); }
  private async sites() { return this.db.collection('sites').find({ isActive: { $ne: false } }, { projection: { id: 1, name: 1 } }).toArray(); }

  async preview(kind: TdlKind, file: Buffer) {
    const rows = parseTdlCsv(kind, file);
    const sites = await this.sites();
    const current = await this.collection().findOne({ kind });
    const departments = [...new Set(rows.map(r => r.department))].map(name => {
      const target = suggestedSiteName(name);
      const matches = sites.filter(s => s.name?.replace(/^Booran\s+/i, '').toLowerCase() === target?.toLowerCase());
      const saved = rowSite(current, { department: name });
      return { name, count: rows.filter(r => r.department === name).length,
        siteId: saved && sites.some(s => s.id === saved) ? saved : matches.length === 1 ? matches[0].id : '' };
    });
    return { kind, count: rows.length, departments, sites: sites.map(({ id, name }) => ({ id, name })) };
  }

  async import(kind: TdlKind, file: Buffer, mappingInput: unknown, sourceAsOf: string, user: UserProfileDto) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('Only administrators can import TDL datasets.');
    const rows = parseTdlCsv(kind, file);
    if (typeof sourceAsOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(sourceAsOf) || !Number.isFinite(Date.parse(sourceAsOf)) || new Date(sourceAsOf).toISOString().slice(0, 10) !== sourceAsOf) {
      throw new BadRequestException('Enter the export snapshot date as YYYY-MM-DD.');
    }
    if (!mappingInput || typeof mappingInput !== 'object' || Array.isArray(mappingInput)) throw new BadRequestException('Department mapping must be an object.');
    const knownSites = new Set((await this.sites()).map(s => s.id));
    const departments = new Set(rows.map(r => r.department));
    const mapping: Record<string, string> = Object.create(null);
    for (const [department, siteId] of Object.entries(mappingInput)) {
      if (!departments.has(department) || typeof siteId !== 'string' || (siteId && !knownSites.has(siteId))) {
        throw new BadRequestException('Department mapping contains an unknown department or site.');
      }
      if (siteId) mapping[department] = siteId;
    }
    const snapshot: Snapshot = { kind, rows, mapping, sourceAsOf, importedAt: new Date().toISOString(), importedBy: user.id };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 10 * 1024 * 1024) throw new BadRequestException('This dataset is too large to import as a snapshot.');
    // One document per dataset: replacing a snapshot is atomic and re-importing
    // cannot duplicate history or merge the 27 out rows into the 5,511 loans.
    await this.collection().updateOne({ _id: kind as any }, { $set: snapshot }, { upsert: true });
    return { kind, count: rows.length, unmapped: rows.filter(r => !rowSite(snapshot, r)).length, sourceAsOf };
  }

  async list(kind: TdlKind, user: UserProfileDto, query: { siteId?: string; page?: string; q?: string }, id?: string) {
    if (query.q !== undefined && typeof query.q !== 'string') throw new BadRequestException('Search must be text.');
    const allowed = siteScope(user, query.siteId);
    const snapshot = await this.collection().findOne({ kind });
    const admin = user.role === 'ADMIN';
    // Scope each row by its own department/latest allocation. A vehicle's
    // all_departments_used value never grants access to another site's loans.
    const visible = (snapshot?.rows || []).filter(row => allowed === undefined ||
      (!!rowSite(snapshot, row) && allowed.includes(rowSite(snapshot, row))));
    const term = (query.q || '').trim().slice(0, 200).toLowerCase();
    const privateFleetFields = ['all_departments_used', 'total_loans', 'first_loan_date'];
    const matches = visible.filter(row => (!id || row.id === id) && (!term || Object.entries(row.data)
      .some(([key, value]) => (admin || !privateFleetFields.includes(key)) && value.toLowerCase().includes(term))));
    const page = Math.min(Math.max(1, Math.ceil(matches.length / 25)), Math.max(1, Number.parseInt(query.page || '1', 10) || 1));
    const items = matches.slice((page - 1) * 25, page * 25).map(row => {
      const data = { ...row.data };
      if (!admin && (kind === 'fleet' || kind === 'recent')) {
        // Cross-department lifetime statistics are administrator information.
        delete data.all_departments_used; delete data.total_loans; delete data.first_loan_date;
      }
      return { id: row.id, siteId: rowSite(snapshot, row), data };
    });
    if (id) { if (!items[0]) throw new NotFoundException('TDL record not found.'); return items[0]; }
    return { kind, total: matches.length, page, pages: Math.max(1, Math.ceil(matches.length / 25)), items,
      columns: TDL_COLUMNS[kind].filter(c => admin || !['all_departments_used', 'total_loans', 'first_loan_date'].includes(c)),
      sourceAsOf: snapshot?.sourceAsOf || null, importedAt: snapshot?.importedAt || null,
      ...(admin ? { sourceTotal: snapshot?.rows.length || 0, unmapped: (snapshot?.rows || []).filter(row => !rowSite(snapshot, row)).length } : {}) };
  }
}

@Controller('tdl')
export class TdlController {
  constructor(private readonly service: TdlService, private readonly auth: AuthService) {}
  private async admin(authorization?: string) {
    const user = await this.auth.resolveUserFromAuthorization(authorization);
    if (user.role !== 'ADMIN') throw new ForbiddenException('Only administrators can import TDL datasets.');
    return user;
  }
  private file(file?: Express.Multer.File) {
    if (!file?.buffer) throw new BadRequestException('Select a CSV file.');
    return file.buffer;
  }
  @Post(':kind/preview')
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 3 } }))
  async preview(@Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Headers('authorization') authorization?: string) {
    await this.admin(authorization);
    return this.service.preview(tdlKind(kind), this.file(file));
  }
  @Post(':kind/import')
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 3 } }))
  async import(@Param('kind') kind: string, @UploadedFile() file: Express.Multer.File, @Body('mapping') input: string, @Body('sourceAsOf') sourceAsOf: string, @Headers('authorization') authorization?: string) {
    const user = await this.admin(authorization);
    let mapping: unknown;
    try { mapping = JSON.parse(input); } catch { throw new BadRequestException('Invalid department mapping.'); }
    return this.service.import(tdlKind(kind), this.file(file), mapping, sourceAsOf, user);
  }
  @Get(':kind')
  @Header('Cache-Control', 'private, no-store')
  async list(@Param('kind') kind: string, @Query() query: { siteId?: string; page?: string; q?: string }, @Headers('authorization') authorization?: string) {
    return this.service.list(tdlKind(kind), await this.auth.resolveUserFromAuthorization(authorization), query);
  }
  @Get(':kind/:id')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Param('kind') kind: string, @Param('id') id: string, @Headers('authorization') authorization?: string) {
    return this.service.list(tdlKind(kind), await this.auth.resolveUserFromAuthorization(authorization), {}, id);
  }
}

@Module({ imports: [AuthModule], controllers: [TdlController], providers: [TdlService] })
export class TdlModule {}
