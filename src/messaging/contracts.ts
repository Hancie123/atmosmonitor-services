import { randomUUID } from 'node:crypto';

/**
 * Asynchronous message contracts shared by the services. They are versioned so producers
 * and consumers can be deployed independently, which is a core microservice property.
 *
 *   ingestion ──telemetry.received / device.heartbeat──▶ [telemetry queue] ──▶ processor
 *   processor ──aqi.threshold_exceeded──────────────────▶ [alerts queue]    ──▶ alerts
 */
export interface Envelope<T = unknown> {
  id: string;
  type: string;
  version: number;
  occurredAt: string;
  correlationId: string;
  data: T;
}

export const MessageTypes = {
  TelemetryReceived: 'telemetry.received',
  DeviceHeartbeat: 'device.heartbeat',
  AqiThresholdExceeded: 'aqi.threshold_exceeded',
} as const;

export type Metric = 'pm1_0' | 'pm2_5' | 'pm10' | 'co2' | 'tvoc' | 'temperature' | 'humidity' | 'pressure' | 'rssi';

export type Reading = { recorded_at: string } & Partial<Record<Metric, number | null>>;

export interface TelemetryReceived {
  deviceUuid: string;
  firmware: string | null;
  ip: string | null;
  receivedAt: string;
  readings: Reading[];
}

export interface DeviceHeartbeat {
  deviceUuid: string;
  firmware: string | null;
  ip: string | null;
  receivedAt: string;
}

export interface AqiThresholdExceeded {
  deviceUuid: string;
  deviceName: string;
  locationId: number | null;
  locationName: string | null;
  usAqi: number;
  category: { key: string; label: string };
  recordedAt: string;
}

export function createEnvelope<T>(type: string, data: T, correlationId: string): Envelope<T> {
  return {
    id: randomUUID(),
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId,
    data,
  };
}

export function isEnvelope(value: unknown): value is Envelope {
  const candidate = value as Partial<Envelope> | null;

  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.id === 'string' &&
    typeof candidate.type === 'string' &&
    typeof candidate.correlationId === 'string' &&
    typeof candidate.data === 'object' &&
    candidate.data !== null
  );
}
