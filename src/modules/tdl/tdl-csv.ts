import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';

export const TDL_COLUMNS = {
  history: ['tdl_department', 'rego', 'stock_number', 'vehicle_description', 'customer_name', 'customer_mobile', 'enquiry_source', 'issued_by', 'loan_start', 'loan_end', 'trade_plate'],
  fleet: ['rego', 'stock_number', 'latest_tdl_department', 'all_departments_used', 'vehicle_description', 'total_loans', 'first_loan_date', 'last_loan_date', 'days_since_last_loan', 'currently_out_per_tdl', 'likely_active_fleet'],
  recent: ['rego', 'stock_number', 'latest_tdl_department', 'all_departments_used', 'vehicle_description', 'total_loans', 'first_loan_date', 'last_loan_date', 'days_since_last_loan', 'currently_out_per_tdl', 'likely_active_fleet'],
  out: ['tdl_department', 'rego', 'stock_number', 'vehicle_description', 'customer_name', 'customer_mobile', 'issued_by', 'loan_start'],
  bookings: ['start_melbourne', 'end_melbourne', 'loan_car', 'booked_by', 'customer_name'],
} as const;
export type TdlKind = keyof typeof TDL_COLUMNS;
export type TdlRow = { id: string; department: string; data: Record<string, string> };
export function tdlKind(value: string): TdlKind {
  if (!Object.prototype.hasOwnProperty.call(TDL_COLUMNS, value)) throw new BadRequestException('Choose history, fleet, recent, out or bookings.');
  return value as TdlKind;
}

// CSV state machine preserves quoted commas, escaped quotes and multiline cells.
// Never execute cell contents or turn TDL rows into signed legal agreements.
export function parseTdlCsv(kind: TdlKind, buffer: Buffer): TdlRow[] {
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) throw new BadRequestException('Upload a CSV smaller than 8 MB.');
  const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (source.includes('\uFFFD') || source.includes('\0')) throw new BadRequestException('CSV must use UTF-8 text.');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, closed = false;
  const pushCell = () => { row.push(cell); cell = ''; closed = false; };
  const pushRow = () => { pushCell(); if (row.some(value => value !== '')) rows.push(row); row = []; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; closed = true; }
      } else cell += c;
    } else if (c === ',' ) pushCell();
    else if (c === '\r' || c === '\n') { pushRow(); if (c === '\r' && source[i + 1] === '\n') i++; }
    else if (c === '"' && !cell && !closed) quoted = true;
    else { if (closed || c === '"') throw new BadRequestException('Malformed CSV quoting.'); cell += c; }
    if (cell.length > 6000 || row.length > 30 || rows.length > 15001) throw new BadRequestException('CSV exceeds the supported row or cell limits.');
  }
  if (quoted) throw new BadRequestException('CSV has an unclosed quoted field.');
  if (cell || row.length || closed) pushRow();
  const header = rows.shift();
  const columns = [...TDL_COLUMNS[kind]] as string[];
  if (!header || header.length !== columns.length || header.some((name, i) => name !== columns[i])) {
    throw new BadRequestException(`The CSV columns do not match the ${kind} dataset.`);
  }
  if (!rows.length || rows.length > 15000) throw new BadRequestException('CSV must contain between 1 and 15,000 records.');
  const result = rows.map((values, index) => {
    if (values.length !== header.length) throw new BadRequestException(`CSV row ${index + 2} has the wrong number of fields.`);
    const data = Object.fromEntries(header.map((key, i) => [key, values[i]]));
    const department = (data.tdl_department || data.latest_tdl_department || data.loan_car || '').trim();
    if (!department) throw new BadRequestException(`CSV row ${index + 2} is missing its department or vehicle label.`);
    const id = createHash('sha256').update(JSON.stringify([kind, index, values])).digest('hex');
    return { id, department, data };
  });
  if (kind === 'fleet' || kind === 'recent') {
    const keys = result.map(r => JSON.stringify([r.data.rego, r.data.stock_number]));
    if (new Set(keys).size !== keys.length) throw new BadRequestException('Fleet CSV contains duplicate vehicle keys.');
  }
  return result;
}

export function suggestedSiteName(department: string): string | undefined {
  if (['Kia', 'Service Department KIA'].includes(department) || /KIA SERVICE$/.test(department)) return 'Dandenong Kia';
  if (['MG', 'Service Department MG'].includes(department)) return 'Dandenong MG';
  if (['GWM', 'Service Department GWM'].includes(department) || /^GWM LOAN [1-6]$/.test(department)) return 'Dandenong GWM';
  if (['Nissan', 'Service Department Nissan'].includes(department)) return 'Dandenong Nissan';
  if (['Jaecoo', 'Dandenong Jaecoo NEW'].includes(department)) return 'Dandenong Jaecoo';
  // "Used" does not identify a dealership. Keep it admin-only until mapped.
  return undefined;
}
