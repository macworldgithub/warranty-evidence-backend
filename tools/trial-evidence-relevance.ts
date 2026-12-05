/**
 * Read-only trial of the photo relevance check on existing warranty evidence.
 * It reads cases and photo files, asks the vision model about each photo and
 * prints what would have been flagged. It writes nothing to MongoDB or disk.
 * Each photo is one paid model call, so the sample is small by default.
 *
 * Run it ON THE SERVER (the photo files are on its disk):
 *   npx ts-node --transpile-only tools/trial-evidence-relevance.ts              # 30 photos
 *   npx ts-node --transpile-only tools/trial-evidence-relevance.ts --limit 100
 *   npx ts-node --transpile-only tools/trial-evidence-relevance.ts --rule front_vehicle_photo
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { StorageService } from '../src/common/storage/storage.service';
import { EvidenceAiService } from '../src/modules/evidence-ai/evidence-ai.service';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const limit = Math.max(1, Number(arg('--limit') || 30));
const onlyRule = arg('--rule');
const IMAGE = /\.(jpe?g|png|webp)(\?|$)/i;

(async () => {
  const uri = Object.entries(process.env).find(([k, v]) => /^MONGO/.test(k) && v)?.[1];
  if (!uri) throw new Error('No MongoDB connection string in the environment.');
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set in this environment.');
  const storage = new StorageService({ get: (key: string) => process.env[key] } as any);
  const ai = new EvidenceAiService({} as any);
  await mongoose.connect(uri);
  const cases = await mongoose.connection.db!.collection('warranty_cases')
    .find({}, { projection: { id: 1, roNumber: 1, evidenceItems: 1 } }).sort({ createdAt: -1 }).toArray();

  const items = cases.flatMap(c => (c.evidenceItems || [])
    .filter((e: any) => e.mediaType === 'image' && typeof e.storageUrl === 'string' && e.storageUrl.startsWith('/uploads/') && IMAGE.test(e.storageUrl) && (!onlyRule || e.ruleKey === onlyRule))
    .map((e: any) => ({ caseId: c.id, ro: c.roNumber, ruleKey: e.ruleKey, url: e.storageUrl as string })));
  // Spread the sample over the evidence types instead of taking the newest case's photos.
  const byRule = new Map<string, typeof items>();
  items.forEach(i => byRule.set(i.ruleKey, [...(byRule.get(i.ruleKey) || []), i]));
  const sample: typeof items = [];
  for (let round = 0; sample.length < limit && round < items.length; round++) {
    let added = false;
    for (const list of byRule.values()) if (list[round] && sample.length < limit) { sample.push(list[round]); added = true; }
    if (!added) break;
  }
  console.log(`Storage: ${storage.describeTarget()} | image evidence items: ${items.length} | trial sample: ${sample.length}`);

  const tally: Record<string, number> = {};
  const flagged: string[] = [];
  let missing = 0, failed = 0;
  for (const [n, item] of sample.entries()) {
    const buffer = await storage.readFile(item.url);
    if (!buffer) { missing++; continue; }
    try {
      const light = await ai.brightness(buffer);
      const { relevance } = await ai.assess(buffer, item.ruleKey);
      tally[relevance.category] = (tally[relevance.category] || 0) + 1;
      const stats = light ? ` | brightness ${Math.round(light.mean)}/255 spread ${Math.round(light.spread)}` : '';
      const line = `${item.ro || item.caseId} | ${item.ruleKey} | ${relevance.category} | ${relevance.reason}${stats}`;
      if (relevance.flagged) flagged.push(line);
      console.log(`[${n + 1}/${sample.length}] ${relevance.flagged ? 'FLAG' : 'ok  '} ${line}`);
    } catch (err: any) { failed++; console.log(`[${n + 1}/${sample.length}] failed ${item.ruleKey}: ${err?.message}`); }
  }
  const checked = Object.values(tally).reduce((a, b) => a + b, 0);
  console.log(`\nChecked ${checked} | would flag ${flagged.length} (${checked ? Math.round((flagged.length / checked) * 100) : 0}%) | file missing ${missing} | model failed ${failed}`);
  console.log('By verdict:', JSON.stringify(tally));
  if (flagged.length) console.log('Would be flagged:\n  ' + flagged.join('\n  '));
  await mongoose.disconnect();
})().catch(err => { console.error(err.message || err); process.exit(1); });
