/**
 * Moves base64 images stored inside loan_agreements documents into files
 * (StorageService: server disk or S3) and replaces them with URLs.
 *
 * Run it ON THE SERVER, so local files land in the server's uploads folder:
 *   npx ts-node --transpile-only tools/migrate-loan-media.ts            # dry run, changes nothing
 *   npx ts-node --transpile-only tools/migrate-loan-media.ts --apply    # backs up, then converts
 *   (--confirm-local is also needed when storage is the local disk)
 *
 * The dry run lets the database measure each image and sends back only the
 * first bytes, so it stays fast. --apply streams one agreement at a time.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import mongoose from 'mongoose';
import { StorageService } from '../src/common/storage/storage.service';
import { LoanMedia } from '../src/modules/loan-agreements/loan-media';
import { isInlineImage, inspectImageDataUrl } from '../src/common/storage/image-data-url';

const apply = process.argv.includes('--apply');
const confirmLocal = process.argv.includes('--confirm-local');
const PHOTO_SLOTS = ['front', 'rear', 'driverSide', 'passengerSide', 'odometerDash'];

// [dotted path, file name stem, is a signature]
const FIELDS: Array<[string, string, boolean]> = [['customer.licencePhotoUrl', 'licence', false]];
for (const slot of PHOTO_SLOTS) FIELDS.push([`outbound.photos.${slot}`, `out-${slot}`, false], [`inbound.photos.${slot}`, `in-${slot}`, false]);
FIELDS.push(['signatures.borrowerSignatureDataUrl', 'borrower-signature', true], ['signatures.staffSignatureDataUrl', 'staff-signature', true]);

const get = (doc: any, p: string) => p.split('.').reduce((o: any, k) => o?.[k], doc);
const mb = (n: number) => (n / 1048576).toFixed(1);

(async () => {
  const uri = Object.entries(process.env).find(([k, v]) => /^MONGO/.test(k) && v)?.[1];
  if (!uri) throw new Error('No MongoDB connection string in the environment.');
  const storage = new StorageService({ get: (key: string) => process.env[key] } as any);
  const media = new LoanMedia(storage);
  const t0 = Date.now();
  const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
  console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'} | storage target: ${storage.describeTarget()}`);
  if (apply && storage.describeTarget().startsWith('local') && !confirmLocal) {
    throw new Error('Storage is the local disk. Run this on the server that serves /uploads, then add --confirm-local.');
  }

  log('Connecting to the database...');
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  const col = db.collection('loan_agreements');
  const stats = await db.command({ collStats: 'loan_agreements' });
  log(`Connected. ${stats.count} agreements, ${mb(stats.size)} MB of documents.`);

  if (!apply) {
    // The database measures each field; only 48 characters per field come back.
    const project: Record<string, any> = { id: 1 };
    FIELDS.forEach(([p], i) => {
      const v = { $ifNull: [`$${p}`, ''] };
      const isStr = { $eq: [{ $type: `$${p}` }, 'string'] };
      project[`h${i}`] = { $cond: [isStr, { $substrBytes: [v, 0, 48] }, ''] };
      project[`l${i}`] = { $cond: [isStr, { $strLenBytes: v }, 0] };
    });
    const rows = await col.aggregate([{ $project: project }]).toArray();
    log(`Measured ${rows.length} agreements.`);
    let images = 0, chars = 0, withImages = 0;
    const skipped: string[] = [];
    for (const row of rows) {
      let any = false;
      FIELDS.forEach(([p], i) => {
        const head = row[`h${i}`] as string;
        if (!isInlineImage(head)) return;
        if (!inspectImageDataUrl(head)) { skipped.push(`${row.id} ${p} (${row[`l${i}`]} chars, not a real image)`); return; }
        images++; chars += row[`l${i}`]; any = true;
      });
      if (any) withImages++;
    }
    console.log(`Agreements: ${rows.length} | with inline images: ${withImages} | images to convert: ${images} (${mb(chars)} MB of text)`);
    if (skipped.length) console.log(`Would be left unchanged (${skipped.length}):\n  ${skipped.join('\n  ')}`);
    console.log(`Documents would shrink from about ${mb(stats.size)} MB to about ${mb(Math.max(0, stats.size - chars))} MB.`);
    await mongoose.disconnect();
    return;
  }

  fs.mkdirSync('backups', { recursive: true });
  const backup = path.join('backups', `loan_agreements-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const out = fs.openSync(backup, 'w');
  let images = 0, chars = 0, touched = 0, n = 0;
  const skipped: string[] = [];
  for await (const doc of col.find({}, { batchSize: 1 })) {
    fs.writeSync(out, JSON.stringify(doc) + '\n'); // one agreement per line, written before it is changed
    const set: Record<string, string> = {};
    for (const [p, stem, isSig] of FIELDS) {
      const value = get(doc, p);
      if (!isInlineImage(value)) continue;
      if (!inspectImageDataUrl(value)) { skipped.push(`${doc.id} ${p} (${value.length} chars, not a real image)`); continue; }
      images++; chars += value.length;
      set[p] = (isSig ? await media.signature(value, media.folder(doc.id), stem) : await media.photo(value, media.folder(doc.id), stem, p)) as string;
    }
    if (Object.keys(set).length) { await col.updateOne({ _id: doc._id }, { $set: set }); touched++; }
    if (++n % 5 === 0) log(`Done ${n}/${stats.count}`);
  }
  fs.closeSync(out);
  console.log(`Backup written: ${path.resolve(backup)} (${mb(fs.statSync(backup).size)} MB)`);
  console.log(`Agreements: ${n} | updated: ${touched} | images converted: ${images} (${mb(chars)} MB of text)`);
  if (skipped.length) console.log(`Left unchanged (${skipped.length}):\n  ${skipped.join('\n  ')}`);
  const after = await db.command({ collStats: 'loan_agreements' });
  console.log(`Collection documents: ${mb(stats.size)} MB -> ${mb(after.size)} MB`);
  await mongoose.disconnect();
})().catch(err => { console.error(err.message || err); process.exit(1); });
