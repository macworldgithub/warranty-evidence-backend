/** Controlled benchmark only. All HTTP is intercepted; never reads .env. */
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { InfoAgentService } from '../src/modules/vehicle/infoagent.service';

Logger.overrideLogger(false);
const originalFetch = global.fetch;
const baselinePath = process.argv[2];
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const vin = '1HGCM82633A004352';
async function measure(Service: typeof InfoAgentService) {
  let reports = 0, authentications = 0;
  global.fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://auth.example.test/token') {
      authentications++;
      await delay(50);
      return Response.json({ access_token: 'dummy-token', expires_in: 3600 });
    }
    if (url === 'https://provider.example.test/nevdis/v1/vehicle-report') {
      reports++;
      await delay(200);
      const body = JSON.parse(String(init?.body));
      return Response.json({ result: { responseCode: 'SUCCESS', vehicles: [{
        identification: { plate: body.plate || 'TEST01', state: body.state || 'VIC', vin },
        extendedData: { makeDescription: 'Honda', modelDescription: 'Accord' },
        vehicleAge: { yearOfManufacture: 2003 },
      }] } });
    }
    throw new Error('Benchmark blocks all real network access.');
  };
  const service = new Service(new ConfigService({
    INFOAGENT_CLIENT_ID: 'dummy', INFOAGENT_CLIENT_SECRET: 'dummy',
    INFOAGENT_BASE_URL: 'https://provider.example.test', INFOAGENT_AUTH_URL: 'https://auth.example.test/token',
    INFOAGENT_CACHE_TTL_MS: '60000',
  }));
  let start = performance.now();
  await service.lookupVehicle({ rego: 'TEST01', state: 'VIC' });
  const coldMs = performance.now() - start;
  const repeatedMs: number[] = [];
  for (let i = 0; i < 3; i++) {
    start = performance.now();
    await service.lookupVehicle({ rego: 'TEST01', state: 'VIC' });
    repeatedMs.push(performance.now() - start);
  }
  start = performance.now();
  await service.lookupByVin({ vin });
  return {
    coldMs: +coldMs.toFixed(2),
    repeatedMeanMs: +(repeatedMs.reduce((a, b) => a + b, 0) / repeatedMs.length).toFixed(2),
    regoToVinFollowupMs: +(performance.now() - start).toFixed(2),
    reportRequests: reports, authentications,
  };
}
async function main() {
  try {
    const before = baselinePath ? await measure(require(resolve(baselinePath)).InfoAgentService) : undefined;
    const after = await measure(InfoAgentService);
    const report = { scope: 'Controlled local benchmark; no paid provider calls. Simulated OAuth 50ms, report 200ms.', before, after };
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/rego-performance.json', JSON.stringify(report, null, 2) + '\n');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally { global.fetch = originalFetch; }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
