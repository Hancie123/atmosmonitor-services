import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { aqiCategoryByKey } from '../common/aqi.js';
import { MessageTypes, type AqiThresholdExceeded, type Envelope } from '../messaging/contracts.js';
import { MESSAGE_BROKER, PermanentFailure, type MessageBroker } from '../messaging/message-broker.js';
import { Queues } from '../messaging/messaging.module.js';
import { shouldNotify } from './alert-policy.js';
import { ALERT_STORE, type AlertStore } from './alert-store.js';
import { ALERTS_OPTIONS } from './alerts.tokens.js';
import { NOTIFIER, type Notifier } from './notifier.js';

export interface AlertsOptions {
  cooldownMs: number;
  concurrency: number;
}

/** Consumes `aqi.threshold_exceeded` events, records them and notifies according to the alert policy. */
@Injectable()
export class AlertsConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(AlertsConsumer.name);

  constructor(
    @Inject(MESSAGE_BROKER) private readonly broker: MessageBroker,
    @Inject(ALERT_STORE) private readonly store: AlertStore,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(ALERTS_OPTIONS) private readonly options: AlertsOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.broker.subscribe(Queues.alerts, (envelope) => this.handle(envelope), { concurrency: this.options.concurrency });
  }

  async handle(envelope: Envelope): Promise<void> {
    if (envelope.type !== MessageTypes.AqiThresholdExceeded) {
      throw new PermanentFailure(`Unsupported message type "${envelope.type}"`);
    }

    const data = envelope.data as Partial<AqiThresholdExceeded>;
    const recordedAt = new Date(data.recordedAt ?? Number.NaN);

    if (
      typeof data.deviceUuid !== 'string' ||
      typeof data.deviceName !== 'string' ||
      typeof data.usAqi !== 'number' ||
      !aqiCategoryByKey(data.category?.key ?? '') ||
      Number.isNaN(recordedAt.getTime())
    ) {
      throw new PermanentFailure(`Malformed alert payload in message ${envelope.id}`);
    }

    const categoryKey = data.category!.key;
    const previous = await this.store.latestNotified(data.deviceUuid);
    const notify = shouldNotify(previous, { categoryKey, recordedAt }, this.options.cooldownMs);

    const record = await this.store.insert({
      id: randomUUID(),
      deviceUuid: data.deviceUuid,
      deviceName: data.deviceName,
      locationId: data.locationId ?? null,
      locationName: data.locationName ?? null,
      usAqi: data.usAqi,
      categoryKey,
      recordedAt,
      notified: notify,
      correlationId: envelope.correlationId,
    });

    if (!record) {
      this.logger.log(`Duplicate alert for ${data.deviceUuid} at ${recordedAt.toISOString()} ignored [${envelope.correlationId}]`);

      return;
    }

    if (!notify) {
      this.logger.log(`Alert ${record.id} recorded without notification (cooldown) [${envelope.correlationId}]`);

      return;
    }

    try {
      await this.notifier.notify(record);
      this.logger.log(`Alert ${record.id} notified: AQI ${record.usAqi} for ${record.deviceName} [${envelope.correlationId}]`);
    } catch (error) {
      // Notification is best-effort. The alert is still recorded and visible on the dashboard.
      await this.store.setNotified(record.id, false);
      this.logger.error(`Notification for alert ${record.id} failed: ${(error as Error).message}`);
    }
  }
}
