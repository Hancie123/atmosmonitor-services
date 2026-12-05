import { CoreRejectedError, CoreUnavailableError, type CoreClient, type IngestResult } from '../core-client/core-client.js';
import { createEnvelope, MessageTypes, type TelemetryReceived } from '../messaging/contracts.js';
import { InMemoryBroker } from '../messaging/in-memory.broker.js';
import { PermanentFailure } from '../messaging/message-broker.js';
import { TelemetryConsumer } from './telemetry.consumer.js';

const telemetry = (): TelemetryReceived => ({
  deviceUuid: 'd-1',
  firmware: '1.0.0',
  ip: '203.0.113.7',
  receivedAt: '2026-11-30T12:00:00Z',
  readings: [{ recorded_at: '2026-11-30T12:00:00Z', pm2_5: 60 }],
});

const ingestResult = (peak: number | null): IngestResult => ({
  accepted: 1,
  peak_us_aqi: peak,
  peak_recorded_at: peak === null ? null : '2026-11-30T12:00:00Z',
  device: { uuid: 'd-1', name: 'Roof sensor', location_id: 7, location_name: 'Kathmandu' },
});

describe('TelemetryConsumer', () => {
  let broker: InMemoryBroker;
  let core: { ingestTelemetry: ReturnType<typeof vi.fn>; heartbeat: ReturnType<typeof vi.fn> };
  let consumer: TelemetryConsumer;

  beforeEach(() => {
    broker = new InMemoryBroker();
    core = { ingestTelemetry: vi.fn(), heartbeat: vi.fn() };
    consumer = new TelemetryConsumer(broker, core as unknown as CoreClient, { alertThreshold: 101, concurrency: 1 });
  });

  it('persists telemetry through core and forwards the correlation id', async () => {
    core.ingestTelemetry.mockResolvedValue(ingestResult(42));

    await consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'corr-1'));

    expect(core.ingestTelemetry).toHaveBeenCalledWith(
      'd-1',
      { readings: telemetry().readings, ip: '203.0.113.7', firmware: '1.0.0' },
      'corr-1',
    );
    expect(broker.published).toHaveLength(0);
  });

  it('raises an alert event when the peak AQI crosses the threshold', async () => {
    core.ingestTelemetry.mockResolvedValue(ingestResult(153));

    await consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'corr-2'));

    expect(broker.published).toHaveLength(1);
    expect(broker.published[0]!.queue).toBe('alerts');
    expect(broker.published[0]!.envelope).toMatchObject({
      type: MessageTypes.AqiThresholdExceeded,
      correlationId: 'corr-2',
      data: { deviceUuid: 'd-1', usAqi: 153, category: { key: 'unhealthy' }, locationName: 'Kathmandu' },
    });
  });

  it('relays heartbeats', async () => {
    await consumer.handle(
      createEnvelope(MessageTypes.DeviceHeartbeat, { deviceUuid: 'd-1', firmware: null, ip: null, receivedAt: '' }, 'corr-3'),
    );

    expect(core.heartbeat).toHaveBeenCalledWith('d-1', { ip: null, firmware: null }, 'corr-3');
  });

  it('drops messages for revoked or deleted devices', async () => {
    core.ingestTelemetry.mockRejectedValue(new CoreRejectedError(410, 'gone'));

    await expect(consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'c'))).resolves.toBeUndefined();
  });

  it('dead-letters messages that core rejects as invalid', async () => {
    core.ingestTelemetry.mockRejectedValue(new CoreRejectedError(422, '{"errors":{}}'));

    await expect(consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'c'))).rejects.toBeInstanceOf(PermanentFailure);
  });

  it('retries when core is unavailable or the service token is wrong', async () => {
    core.ingestTelemetry.mockRejectedValueOnce(new CoreUnavailableError('down'));
    await expect(consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'c'))).rejects.toBeInstanceOf(CoreUnavailableError);

    core.ingestTelemetry.mockRejectedValueOnce(new CoreRejectedError(401, 'unauthorized'));
    await expect(consumer.handle(createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'c'))).rejects.toBeInstanceOf(CoreRejectedError);
  });

  it('dead-letters unknown message types', async () => {
    await expect(consumer.handle(createEnvelope('something.else', {}, 'c'))).rejects.toBeInstanceOf(PermanentFailure);
  });

  it('is retried by the broker until it succeeds (at-least-once)', async () => {
    core.ingestTelemetry.mockRejectedValueOnce(new CoreUnavailableError('blip')).mockResolvedValue(ingestResult(10));
    await broker.subscribe('telemetry', (envelope) => consumer.handle(envelope));

    await broker.publish('telemetry', createEnvelope(MessageTypes.TelemetryReceived, telemetry(), 'c'));
    await broker.drain();

    expect(core.ingestTelemetry).toHaveBeenCalledTimes(2);
    expect(broker.deadLettered).toHaveLength(0);
  });
});
