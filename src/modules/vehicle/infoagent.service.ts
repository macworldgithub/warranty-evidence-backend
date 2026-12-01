import { BadGatewayException, BadRequestException, Injectable, Logger, GatewayTimeoutException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const DEFAULT_BASE_URL = 'https://api.dev.infoagent.com.au';
const DEFAULT_AUTH_URL = DEFAULT_BASE_URL + '/auth/v1/token/oauth';
const REPORT_PATH = '/nevdis/v1/vehicle-report';
// Same products as booran-sales-floor-backend/lib/infoagent.js.
const PRODUCTS = ['VEHICLE_AGE', 'EXTENDED_DATA', 'HIGH_PERFORMANCE_INFO', 'REGISTRATION', 'STOLEN_INFO', 'WRITTEN_OFF_INFO'];

export interface LookupTiming { totalMs: number; authMs: number; providerMs: number; processingMs: number; cache: 'miss' | 'hit' | 'coalesced'; cachedAgeMs?: number; }

export interface InfoAgentVehicle {
  lookupTiming?: LookupTiming;
  rego: string;
  state: string;
  vin: string;
  make: string;
  model: string;
  year: number | null;
  compliancePlate: string | null;
  bodyType: string;
  vehicleType: string;
  colour: string;
  engineNumber: string;
  registration: { status: string; expiryDate: string | null };
  riskFlags: { isStolen: boolean; isWrittenOff: boolean; stolenIncidents: Record<string, unknown>[]; writtenOffIncidents: Record<string, unknown>[] };
  warnings: string[];
  source: 'InfoAgent NEVDIS';
}

/** Mirrors Sales Floor's NEVDIS response contract, including its no-result semantics. */
export function normalizeInfoAgentResponse(raw: any, requestedPlate?: string, requestedState?: string): InfoAgentVehicle | null {
  if (!raw?.result || raw.result.responseCode !== 'SUCCESS') return null;
  const vehicle = raw.result.vehicles?.[0];
  if (!vehicle || typeof vehicle !== 'object') return null;
  const ident = vehicle.identification || {};
  const ext = vehicle.extendedData || {};
  const age = vehicle.vehicleAge || {};
  const rego = vehicle.registration || {};
  const stolen = vehicle.stolenInfo || {};
  const wovr = vehicle.writtenOffInfo || {};
  const stolenIncidents = Array.isArray(stolen.incidents) ? stolen.incidents : [];
  const writtenOffIncidents = Array.isArray(wovr.incidents) ? wovr.incidents : [];
  const isStolen = stolenIncidents.length > 0 || Boolean(stolen.isStolen);
  const isWrittenOff = writtenOffIncidents.length > 0 || Boolean(wovr.isWrittenOff);
  const warnings: string[] = [];
  if (isWrittenOff) {
    const code = writtenOffIncidents[0]?.writtenOffCode || 'RECORDED_ON_WOVR';
    warnings.push(`WRITTEN-OFF ALERT: Vehicle recorded on WOVR register (${code})`);
  }
  if (isStolen) {
    const jurisdiction = stolenIncidents[0]?.jurisdiction || ident.state || 'AU';
    warnings.push(`POLICE STOLEN ALERT: Vehicle reported stolen in jurisdiction ${jurisdiction}`);
  }
  const registrationStatus = String(rego.status || '').toUpperCase() || 'UNKNOWN';
  if (registrationStatus.includes('EXPIRED') || registrationStatus.includes('UNREGISTERED')) {
    warnings.push(`REGISTRATION ALERT: Vehicle registration is ${registrationStatus}`);
  }
  return {
    rego: (ident.plate || requestedPlate || '').toUpperCase(),
    state: (ident.state || requestedState || 'VIC').toUpperCase(),
    vin: (ident.vin || '').toUpperCase(),
    make: (ext.makeDescription || ext.makeCode || '').trim(),
    model: (ext.modelDescription || ext.modelCode || '').trim(),
    year: typeof age.yearOfManufacture === 'number' ? age.yearOfManufacture : null,
    compliancePlate: age.compliancePlate || null,
    bodyType: ext.bodyType || '', vehicleType: ext.vehicleType || '',
    colour: ext.colour || '', engineNumber: ext.engineNumber || '',
    registration: { status: registrationStatus, expiryDate: rego.expiryDate || null },
    riskFlags: { isStolen, isWrittenOff, stolenIncidents, writtenOffIncidents },
    warnings, source: 'InfoAgent NEVDIS',
  };
}

@Injectable()
export class InfoAgentService {
  private readonly logger = new Logger(InfoAgentService.name);
  private readonly results = new Map<string, { value: InfoAgentVehicle; createdAt: number }>();
  private token?: { value: string; expiresAt: number };
  private tokenRequest?: Promise<string>;
  private readonly pending = new Map<string, Promise<InfoAgentVehicle | null>>();

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('INFOAGENT_CLIENT_ID') && this.config.get<string>('INFOAGENT_CLIENT_SECRET'));
  }

  private endpoint(value: string): string {
    const url = new URL(value.replace(/\/+$/, ''));
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new ServiceUnavailableException('InfoAgent configuration is invalid.');
    }
    return url.href.replace(/\/+$/, '');
  }

  private timeoutMs(): number {
    const value = Number.parseInt(this.config.get<string>('INFOAGENT_TIMEOUT_MS') || '10000', 10);
    return Number.isFinite(value) && value > 0 ? value : 10000;
  }

  private async accessToken(signal: AbortSignal): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60000) return this.token.value;
    if (this.tokenRequest) return this.tokenRequest;
    this.tokenRequest = this.obtainToken(signal);
    try { return await this.tokenRequest; }
    finally { this.tokenRequest = undefined; }
  }

  private async obtainToken(signal: AbortSignal): Promise<string> {
    if (!this.isConfigured()) throw new ServiceUnavailableException('InfoAgent credentials are not configured.');
    const clientId = this.config.get<string>('INFOAGENT_CLIENT_ID');
    const clientSecret = this.config.get<string>('INFOAGENT_CLIENT_SECRET');
    const now = Date.now();
    try {
      const authUrl = this.endpoint(this.config.get<string>('INFOAGENT_AUTH_URL') || DEFAULT_AUTH_URL);
      const response = await fetch(authUrl, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
        },
        body: 'grant_type=client_credentials', signal, redirect: 'error',
      });
      if (!response.ok) throw new Error('Token rejected');
      const data = await response.json();
      const token = data.access_token || data.token;
      const lifetime = Number(data.expires_in || 3600);
      if (typeof token !== 'string' || !token || !Number.isFinite(lifetime) || lifetime <= 0) throw new Error('Invalid token');
      this.token = { value: token, expiresAt: now + lifetime * 1000 };
      return token;
    } catch {
      // Unlike a raw provider error, this can safely be returned to Warranty clients.
      throw new ServiceUnavailableException('InfoAgent authentication failed. Please contact your administrator.');
    }
  }

  lookupVehicle({ rego, state = 'VIC' }: { rego: string; state?: string }): Promise<InfoAgentVehicle | null> {
    const plate = rego.trim().toUpperCase();
    const jurisdiction = state.trim().toUpperCase();
    return this.report({ plate, state: jurisdiction }, plate, jurisdiction);
  }

  lookupByVin({ vin }: { vin: string }): Promise<InfoAgentVehicle | null> {
    return this.report({ vin: vin.trim().toUpperCase() });
  }

  private cacheTtlMs(): number {
    const value = Number(this.config.get<string>('INFOAGENT_CACHE_TTL_MS') ?? '60000');
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 300000) : 60000;
  }

  private measured(vehicle: InfoAgentVehicle | null, timing: LookupTiming): InfoAgentVehicle | null {
    if (!vehicle) return null;
    const copy = structuredClone(vehicle);
    // Keep diagnostic metadata out of shared vehicle data and cached snapshots.
    Object.defineProperty(copy, 'lookupTiming', { value: timing, enumerable: false });
    return copy;
  }

  private remember(key: string, vehicle: InfoAgentVehicle) {
    if (!this.cacheTtlMs()) return;
    if (this.results.size >= 256) this.results.delete(this.results.keys().next().value!);
    this.results.set(key, { value: structuredClone(vehicle), createdAt: Date.now() });
  }

  private async report(identifier: { plate: string; state: string } | { vin: string }, plate?: string, state?: string): Promise<InfoAgentVehicle | null> {
    const started = performance.now();
    const key = JSON.stringify(identifier);
    const cached = this.results.get(key);
    if (cached && Date.now() - cached.createdAt < this.cacheTtlMs()) {
      return this.measured(cached.value, { totalMs: performance.now() - started, authMs: 0, providerMs: 0, processingMs: 0, cache: 'hit', cachedAgeMs: Date.now() - cached.createdAt });
    }
    if (cached) this.results.delete(key);
    const existing = this.pending.get(key);
    if (existing) {
      const vehicle = await existing;
      return this.measured(vehicle, { ...vehicle?.lookupTiming, totalMs: performance.now() - started, authMs: 0, providerMs: 0, processingMs: 0, cache: 'coalesced' });
    }
    const timing: LookupTiming = { totalMs: 0, authMs: 0, providerMs: 0, processingMs: 0, cache: 'miss' };
    // One deadline covers OAuth, report, response body, and the single 401 refresh.
    const signal = AbortSignal.timeout(this.timeoutMs());
    const progress: { field?: 'authMs' | 'providerMs'; startedAt: number } = { startedAt: started };
    let onAbort: () => void;
    const expired = new Promise<never>((_, reject) => {
      onAbort = () => reject(new GatewayTimeoutException('Vehicle lookup timed out. Please retry, or enter the VIN manually.'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const request = Promise.race([this.requestReport(identifier, timing, signal, progress, plate, state), expired]).then(vehicle => {
      timing.totalMs = performance.now() - started;
      const matches = vehicle && /^[A-HJ-NPR-Z0-9]{17}$/.test(vehicle.vin) &&
        ('vin' in identifier ? vehicle.vin === identifier.vin : vehicle.rego.replace(/[ -]/g, '') === plate && vehicle.state === state);
      if (matches) {
        this.remember(key, vehicle);
        // The Rego report already contains VIN details: a follow-up VIN request
        // should reuse the same report rather than purchase it again.
        this.remember(JSON.stringify({ vin: vehicle.vin }), vehicle);
      }
      return this.measured(vehicle, timing);
    });
    this.pending.set(key, request);
    try { return await request; }
    finally {
      signal.removeEventListener('abort', onAbort!);
      this.pending.delete(key);
      const metrics = { ...timing, totalMs: performance.now() - started };
      if (progress.field) metrics[progress.field] += performance.now() - progress.startedAt;
      this.logger.debug(JSON.stringify({ event: 'vehicle_provider_lookup', ...metrics }));
    }
  }

  private async requestReport(identifier: { plate: string; state: string } | { vin: string }, timing: LookupTiming, signal: AbortSignal, progress: { field?: 'authMs' | 'providerMs'; startedAt: number }, plate?: string, state?: string): Promise<InfoAgentVehicle | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const authStarted = performance.now();
      progress.field = 'authMs'; progress.startedAt = authStarted;
      let token: string;
      try { token = await this.accessToken(signal); }
      finally { timing.authMs += performance.now() - authStarted; progress.field = undefined; }
      signal.throwIfAborted();
      let response: Response;
      const providerStarted = performance.now();
      progress.field = 'providerMs'; progress.startedAt = providerStarted;
      try {
        const baseUrl = this.endpoint(this.config.get<string>('INFOAGENT_BASE_URL') || DEFAULT_BASE_URL);
        response = await fetch(baseUrl + REPORT_PATH, {
          method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ ...identifier, products: PRODUCTS }), signal, redirect: 'error',
        });
        if (response.status === 401 && attempt === 0) {
          timing.providerMs += performance.now() - providerStarted; progress.field = undefined;
          if (this.token?.value === token) this.token = undefined;
          await response.body?.cancel();
          continue;
        }
        if (response.status === 403) throw new ServiceUnavailableException('InfoAgent NEVDIS access is not enabled for this client. Please contact your administrator.');
        if (response.status === 404 || response.status === 204) throw new NotFoundException('No vehicle found for this identifier.');
        if (response.status === 400 || response.status === 422) throw new BadRequestException('InfoAgent could not process this vehicle identifier.');
        if (!response.ok) throw new ServiceUnavailableException('InfoAgent lookup is temporarily unavailable. Please retry.');
        let raw: unknown;
        try { raw = await response.json(); }
        catch { throw new BadGatewayException('InfoAgent returned an invalid vehicle report.'); }
        timing.providerMs += performance.now() - providerStarted; progress.field = undefined;
        const processingStarted = performance.now();
        const vehicle = normalizeInfoAgentResponse(raw, plate, state);
        timing.processingMs += performance.now() - processingStarted;
        return vehicle;
      } catch (error) {
        if (progress.field === 'providerMs') timing.providerMs += performance.now() - providerStarted;
        progress.field = undefined;
        if (signal.aborted) throw new GatewayTimeoutException('Vehicle lookup timed out. Please retry, or enter the VIN manually.');
        if (error instanceof BadGatewayException || error instanceof BadRequestException || error instanceof NotFoundException || error instanceof ServiceUnavailableException) throw error;
        throw new ServiceUnavailableException('InfoAgent lookup is temporarily unavailable. Please retry.');
      }
    }
    throw new ServiceUnavailableException('InfoAgent authentication failed. Please retry.');
  }
}
