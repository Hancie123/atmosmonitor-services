import { MAX_BATCH, validateTelemetry } from './telemetry-validator.js';

describe('validateTelemetry', () => {
  const now = new Date('2026-11-30T12:00:00.750Z');

  it('accepts a single top-level reading and stamps it with the receive time', () => {
    const result = validateTelemetry({ pm2_5: 35.4, humidity: '55' }, '1.2.0', now);

    expect(result).toEqual({
      ok: true,
      firmware: '1.2.0',
      readings: [{ recorded_at: '2026-11-30T12:00:00Z', pm2_5: 35.4, humidity: 55 }],
    });
  });

  it('accepts a batch and normalises timestamps to UTC seconds', () => {
    const result = validateTelemetry(
      { firmware: '2.0.0', readings: [{ recorded_at: '2026-11-30T13:59:30.123+02:00', pm10: 40 }] },
      'ignored-header',
      now,
    );

    expect(result).toEqual({ ok: true, firmware: '2.0.0', readings: [{ recorded_at: '2026-11-30T11:59:30Z', pm10: 40 }] });
  });

  it('rejects out-of-range metrics with Laravel-style error keys', () => {
    const result = validateTelemetry({ pm2_5: -5, humidity: 140 }, undefined, now);

    expect(result.ok).toBe(false);
    expect(Object.keys(!result.ok ? result.errors : {})).toEqual(['readings.0.pm2_5', 'readings.0.humidity']);
  });

  it('rejects readings without any metric', () => {
    const result = validateTelemetry({ readings: [{ recorded_at: now.toISOString() }] }, undefined, now);

    expect(!result.ok && result.errors['readings.0']).toEqual(['A reading must include at least one metric.']);
  });

  it('rejects future and stale timestamps', () => {
    const result = validateTelemetry(
      {
        readings: [
          { recorded_at: '2026-11-30T13:00:00Z', pm2_5: 1 },
          { recorded_at: '2026-11-22T12:00:00Z', pm2_5: 1 },
        ],
      },
      undefined,
      now,
    );

    expect(Object.keys(!result.ok ? result.errors : {})).toEqual(['readings.0.recorded_at', 'readings.1.recorded_at']);
  });

  it('limits the batch size', () => {
    const result = validateTelemetry({ readings: Array.from({ length: MAX_BATCH + 1 }, () => ({ pm2_5: 1 })) }, undefined, now);

    expect(!result.ok && result.errors.readings).toBeDefined();
  });

  it('rejects non-object bodies and oversized firmware strings', () => {
    expect(validateTelemetry([1, 2], undefined, now).ok).toBe(false);
    expect(validateTelemetry({ pm2_5: 1 }, 'x'.repeat(41), now).ok).toBe(false);
  });
});
