import { createEnvelope, MessageTypes, type AqiThresholdExceeded } from '../messaging/contracts.js';
import { InMemoryBroker } from '../messaging/in-memory.broker.js';
import { PermanentFailure } from '../messaging/message-broker.js';
import { shouldNotify } from './alert-policy.js';
import { AlertsConsumer } from './alerts.consumer.js';
import { InMemoryAlertStore } from './in-memory-alert.store.js';
import type { Notifier } from './notifier.js';
import type { Mock } from 'vitest';

const alert = (overrides: Partial<AqiThresholdExceeded> = {}): AqiThresholdExceeded => ({
  deviceUuid: 'd-1',
  deviceName: 'Roof sensor',
  locationId: 7,
  locationName: 'Kathmandu',
  usAqi: 155,
  category: { key: 'unhealthy', label: 'Unhealthy' },
  recordedAt: '2026-11-30T12:00:00Z',
  ...overrides,
});

describe('AlertsConsumer', () => {
  let store: InMemoryAlertStore;
  let notify: Mock<Notifier['notify']>;
  let consumer: AlertsConsumer;

  beforeEach(() => {
    store = new InMemoryAlertStore();
    notify = vi.fn<Notifier['notify']>().mockResolvedValue(undefined);
    consumer = new AlertsConsumer(new InMemoryBroker(), store, { notify }, { cooldownMs: 60 * 60_000, concurrency: 1 });
  });

  const deliver = (data: AqiThresholdExceeded) => consumer.handle(createEnvelope(MessageTypes.AqiThresholdExceeded, data, 'corr'));

  it('records and notifies the first alert for a device', async () => {
    await deliver(alert());

    expect(store.alerts).toHaveLength(1);
    expect(store.alerts[0]).toMatchObject({ deviceUuid: 'd-1', usAqi: 155, categoryKey: 'unhealthy', notified: true, correlationId: 'corr' });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('ignores redelivered duplicates', async () => {
    await deliver(alert());
    await deliver(alert());

    expect(store.alerts).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('records but does not notify within the cooldown unless conditions worsen', async () => {
    await deliver(alert());
    await deliver(alert({ recordedAt: '2026-11-30T12:10:00Z', usAqi: 160 }));
    expect(notify).toHaveBeenCalledTimes(1);

    await deliver(alert({ recordedAt: '2026-11-30T12:20:00Z', usAqi: 230, category: { key: 'very_unhealthy', label: 'Very Unhealthy' } }));
    expect(notify).toHaveBeenCalledTimes(2);
    expect(store.alerts).toHaveLength(3);
  });

  it('keeps the alert but marks it un-notified when the webhook fails', async () => {
    notify.mockRejectedValue(new Error('webhook down'));

    await deliver(alert());

    expect(store.alerts[0]!.notified).toBe(false);
  });

  it('dead-letters malformed payloads', async () => {
    await expect(deliver(alert({ category: { key: 'nope', label: '?' } }))).rejects.toBeInstanceOf(PermanentFailure);
    await expect(consumer.handle(createEnvelope('other.type', {}, 'c'))).rejects.toBeInstanceOf(PermanentFailure);
  });
});

describe('shouldNotify', () => {
  const previous = {
    id: 'a',
    deviceUuid: 'd-1',
    deviceName: 'x',
    locationId: null,
    locationName: null,
    usAqi: 155,
    categoryKey: 'unhealthy',
    recordedAt: new Date('2026-11-30T12:00:00Z'),
    notified: true,
    correlationId: null,
    createdAt: new Date(),
  };
  const hour = 60 * 60_000;

  it('notifies again once the cooldown has passed', () => {
    expect(shouldNotify(previous, { categoryKey: 'unhealthy', recordedAt: new Date('2026-11-30T13:00:00Z') }, hour)).toBe(true);
    expect(shouldNotify(previous, { categoryKey: 'unhealthy', recordedAt: new Date('2026-11-30T12:59:59Z') }, hour)).toBe(false);
  });

  it('does not notify when conditions improve within the cooldown', () => {
    expect(shouldNotify(previous, { categoryKey: 'unhealthy_sensitive', recordedAt: new Date('2026-11-30T12:05:00Z') }, hour)).toBe(false);
  });
});
