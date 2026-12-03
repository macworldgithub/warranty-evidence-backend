/**
 * Moves base64 images stored inside loan_agreements documents into files
 * (StorageService: server disk or S3) and replaces them with URLs.
 *
 * Run it ON THE SERVER, so local files land in the server's uploads folder:
 *   npx ts-node tools/migrate-loan-media.ts            # dry run, changes nothing
 *   npx ts-node tools/migrate-loan-media.ts --apply    # backs up, then converts
 *   (--confirm-local is also needed when storage is the local disk)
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
function fields(doc: any): Array<[string, string, boolean]> {
  const out: Array<[string, string, boolean]> = [['customer.licencePhotoUrl', 'licence', false]];
  for (const slot of PHOTO_SLOTS) {
    out.push([`outbound.photos.${slot}`, `out-${slot}`, false], [`inbound.photos.${slot}`, `in-${slot}`, false]);
  }
  out.push(['signatures.borrowerSignatureDataUrl', 'borrower-signature', true], ['signatures.staffSignatureDataUrl', 'staff-signature', true]);
  return out.filter(([p]) => isInlineImage(p.split('.').reduce((o: any, k) => o?.[k], doc)));
}

(async () => {
  const uri = Object.entries(process.env).find(([k, v]) => /^MONGO/.test(k) && v)?.[1];
  if (!uri) throw new Error('No MongoDB connection string in the environment.');
  const storage = new StorageService({ get: (key: string) => process.env[key] } as any);
  const media = new LoanMedia(storage);
  console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'} | storage target: ${storage.describeTarget()}`);
  if (apply && storage.describeTarget().startsWith('local') && !confirmLocal) {
    throw new Error('Storage is the local disk. Run this on the server that serves /uploads, then add --confirm-local.');
  }

  const t0 = Date.now();
  const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
  log('Connecting to the database...');
  await mongoose.connect(uri);
  log('Connected. Reading loan_agreements...');
  const col = mongoose.connection.db!.collection('loan_agreements');
  const docs = await col.find({}).toArray();
  log(`Read ${docs.length} agreements.`);
  const sizeBefore = docs.reduce((n, d) => n + Buffer.byteLength(JSON.stringify(d)), 0);

  if (apply) {
    fs.mkdirSync('backups', { recursive: true });
    const file = path.join('backups', `loan_agreements-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(docs));
    console.log(`Backup written: ${path.resolve(file)} (${(fs.statSync(file).size / 1048576).toFixed(1)} MB)`);
  }

  let images = 0, bytes = 0, touched = 0;
  const skipped: string[] = [];
  let n = 0;
  for (const doc of docs) {
    if (++n % 10 === 0) log(`Checked ${n}/${docs.length}`);
    const set: Record<string, string> = {};
    for (const [p, stem, isSig] of fields(doc)) {
      const value = p.split('.').reduce((o: any, k) => o?.[k], doc) as string;
      if (!inspectImageDataUrl(value)) { skipped.push(`${doc.id} ${p} (${value.length} chars, not a real image)`); continue; }
      images++; bytes += value.length;
      if (apply) set[p] = (isSig ? await media.signature(value, media.folder(doc.id), stem) : await media.photo(value, media.folder(doc.id), stem, p)) as string;
    }
    if (Object.keys(set).length) { await col.updateOne({ _id: doc._id }, { $set: set }); touched++; }
    else if (!apply && fields(doc).length) touched++;
  }

  console.log(`Agreements: ${docs.length} | with inline images: ${touched} | images ${apply ? 'converted' : 'to convert'}: ${images} (${(bytes / 1048576).toFixed(1)} MB of text)`);
  if (skipped.length) console.log(`Left unchanged (${skipped.length}):\n  ${skipped.join('\n  ')}`);
  if (apply) {
    const after = (await col.find({}).toArray()).reduce((n, d) => n + Buffer.byteLength(JSON.stringify(d)), 0);
    console.log(`Collection documents: ${(sizeBefore / 1048576).toFixed(1)} MB -> ${(after / 1048576).toFixed(1)} MB`);
  } else {
    console.log(`Documents would shrink from about ${(sizeBefore / 1048576).toFixed(1)} MB to about ${((sizeBefore - bytes) / 1048576).toFixed(1)} MB.`);
  }
  await mongoose.disconnect();
})().catch(err => { console.error(err.message || err); process.exit(1); });
