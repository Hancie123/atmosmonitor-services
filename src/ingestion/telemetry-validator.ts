import type { Metric, Reading } from '../messaging/contracts.js';

/**
 * Edge validation for device payloads. It mirrors App\Http\Requests\Api\StoreTelemetryRequest
 * so devices get the same 422 response straight away, before anything is queued. Core
 * validates again when it persists, and remains the authority.
 *
 * Accepts a single reading (metrics at the top level) or a batch:
 *   {"firmware": "1.0.0", "readings": [{"recorded_at": "...", "pm2_5": 12.3}, ...]}
 */
export const MAX_BATCH = 100;

export const METRIC_BOUNDS: Readonly<Record<Metric, [number, number]>> = {
  pm1_0: [0, 1000],
  pm2_5: [0, 1000],
  pm10: [0, 2000],
  co2: [0, 10000],
  tvoc: [0, 60000],
  temperature: [-40, 85],
  humidity: [0, 100],
  pressure: [300, 1100],
  rssi: [-120, 0],
};

const METRICS = Object.keys(METRIC_BOUNDS) as Metric[];
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SKEW_MS = 5 * 60 * 1000;

export type ValidationErrors = Record<string, string[]>;

export type ValidationResult =
  | { ok: true; firmware: string | null; readings: Reading[] }
  | { ok: false; errors: ValidationErrors };

export function validateTelemetry(body: unknown, firmwareHeader: string | undefined, now: Date = new Date()): ValidationResult {
  const errors: ValidationErrors = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, errors: { body: ['The request body must be a JSON object.'] } };
  }

  const payload = body as Record<string, unknown>;

  let firmware: string | null = null;
  const rawFirmware = payload.firmware ?? firmwareHeader;

  if (rawFirmware !== undefined && rawFirmware !== null) {
    if (typeof rawFirmware !== 'string' || rawFirmware.length > 40) {
      add('firmware', 'The firmware must be a string of at most 40 characters.');
    } else {
      firmware = rawFirmware;
    }
  }

  const rawReadings = 'readings' in payload ? payload.readings : [payload];

  if (!Array.isArray(rawReadings) || rawReadings.length === 0) {
    add('readings', 'The readings field must be a non-empty array.');

    return { ok: false, errors };
  }

  if (rawReadings.length > MAX_BATCH) {
    add('readings', `The readings field must not have more than ${MAX_BATCH} items.`);

    return { ok: false, errors };
  }

  const readings: Reading[] = [];
  // Timestamps are fixed at the edge so a redelivered message upserts the same row (idempotency).
  const receivedAt = toSecondPrecision(now);

  rawReadings.forEach((raw, index) => {
    const prefix = `readings.${index}`;

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      add(prefix, 'Each reading must be an object.');

      return;
    }

    const input = raw as Record<string, unknown>;
    const reading: Reading = { recorded_at: receivedAt };
    let metricCount = 0;

    if (input.recorded_at !== undefined && input.recorded_at !== null) {
      const recordedAt = typeof input.recorded_at === 'string' ? new Date(input.recorded_at) : new Date(Number.NaN);

      if (Number.isNaN(recordedAt.getTime())) {
        add(`${prefix}.recorded_at`, 'The recorded_at field must be a valid date.');
      } else if (recordedAt.getTime() < now.getTime() - MAX_AGE_MS || recordedAt.getTime() > now.getTime() + MAX_SKEW_MS) {
        add(`${prefix}.recorded_at`, 'The recorded_at field must be within the last 7 days and not in the future.');
      } else {
        reading.recorded_at = toSecondPrecision(recordedAt);
      }
    }

    for (const metric of METRICS) {
      const value = input[metric];

      if (value === undefined || value === null) {
        continue;
      }

      const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
      const [min, max] = METRIC_BOUNDS[metric];

      if (!Number.isFinite(numeric)) {
        add(`${prefix}.${metric}`, `The ${metric} field must be a number.`);
      } else if (numeric < min || numeric > max) {
        add(`${prefix}.${metric}`, `The ${metric} field must be between ${min} and ${max}.`);
      } else {
        reading[metric] = numeric;
        metricCount++;
      }
    }

    if (metricCount === 0 && !METRICS.some((metric) => errors[`${prefix}.${metric}`])) {
      add(prefix, 'A reading must include at least one metric.');
    }

    readings.push(reading);
  });

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, firmware, readings };
}

function toSecondPrecision(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}
