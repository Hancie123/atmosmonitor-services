import type { Reading } from '../messaging/contracts.js';
import { CORRELATION_HEADER } from '../common/correlation.js';

export const CORE_CLIENT = Symbol('CORE_CLIENT');

export interface CoreDevice {
  uuid: string;
  name: string;
  location_id: number | null;
}

export interface AuthenticatedDevice {
  device: CoreDevice;
  report_interval_seconds: number;
}

export interface IngestResult {
  accepted: number;
  peak_us_aqi: number | null;
  peak_recorded_at: string | null;
  device: CoreDevice & { location_name: string | null };
}

export interface CoreClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

/** Core answered with a 4xx. `permanent` tells consumers whether a retry could ever succeed. */
export class CoreRejectedError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Core rejected the request with HTTP ${status}`);
    this.name = 'CoreRejectedError';
  }

  /** 401/403 point to misconfiguration (a wrong internal token), and 408/429 are transient, so those are retried. */
  get permanent(): boolean {
    return ![401, 403, 408, 429].includes(this.status);
  }
}

/** Network error, timeout or 5xx: core is (temporarily) unavailable. */
export class CoreUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CoreUnavailableError';
  }
}

/**
 * Typed client for the core (Laravel) service's internal API, /api/internal/v1.
 * Every call has a hard timeout and forwards the correlation ID.
 */
export class CoreClient {
  constructor(private readonly options: CoreClientOptions) {}

  /** Resolves a device bearer token. Returns null when core does not recognise it (unknown or revoked). */
  async authenticate(token: string, correlationId: string): Promise<AuthenticatedDevice | null> {
    try {
      return await this.post<AuthenticatedDevice>('/devices/authenticate', { token }, correlationId);
    } catch (error) {
      if (error instanceof CoreRejectedError && error.status === 404) {
        return null;
      }

      throw error;
    }
  }

  async heartbeat(deviceUuid: string, body: { ip: string | null; firmware: string | null }, correlationId: string): Promise<void> {
    await this.post(`/devices/${encodeURIComponent(deviceUuid)}/heartbeat`, body, correlationId);
  }

  async ingestTelemetry(
    deviceUuid: string,
    body: { readings: Reading[]; ip: string | null; firmware: string | null },
    correlationId: string,
  ): Promise<IngestResult> {
    return this.post<IngestResult>(`/devices/${encodeURIComponent(deviceUuid)}/telemetry`, body, correlationId);
  }

  private async post<T>(path: string, body: unknown, correlationId: string): Promise<T> {
    let response: Response;

    try {
      response = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/api/internal/v1${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.token}`,
          [CORRELATION_HEADER]: correlationId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw new CoreUnavailableError(`Core request to ${path} failed`, { cause: error });
    }

    if (response.status >= 500) {
      throw new CoreUnavailableError(`Core responded with HTTP ${response.status} for ${path}`);
    }

    if (response.status >= 400) {
      throw new CoreRejectedError(response.status, (await response.text()).slice(0, 2000));
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }
}
