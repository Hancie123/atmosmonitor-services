import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { aqiCategory } from '../common/aqi.js';
import { CORE_CLIENT, CoreRejectedError, type CoreClient } from '../core-client/core-client.js';
import {
  createEnvelope,
  MessageTypes,
  type AqiThresholdExceeded,
  type DeviceHeartbeat,
  type Envelope,
  type TelemetryReceived,
} from '../messaging/contracts.js';
import { MESSAGE_BROKER, PermanentFailure, type MessageBroker } from '../messaging/message-broker.js';
import { Queues } from '../messaging/messaging.module.js';
import { PROCESSOR_OPTIONS } from './processor.tokens.js';

export interface ProcessorOptions {
  /** AQI at or above which an alert event is raised (101 = Unhealthy for Sensitive Groups). */
  alertThreshold: number;
  concurrency: number;
}

/**
 * Drains the telemetry queue into core at a rate core can sustain.
 *
 * Every step is idempotent, so at-least-once delivery is safe: core upserts readings on
 * (device, recorded_at), and the alerts service de-duplicates on (device, recorded_at).
 */
@Injectable()
export class TelemetryConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelemetryConsumer.name);

  constructor(
    @Inject(MESSAGE_BROKER) private readonly broker: MessageBroker,
    @Inject(CORE_CLIENT) private readonly core: CoreClient,
    @Inject(PROCESSOR_OPTIONS) private readonly options: ProcessorOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.broker.subscribe(Queues.telemetry, (envelope) => this.handle(envelope), { concurrency: this.options.concurrency });
  }

  async handle(envelope: Envelope): Promise<void> {
    try {
      switch (envelope.type) {
        case MessageTypes.TelemetryReceived:
          return await this.ingest(envelope as Envelope<TelemetryReceived>);
        case MessageTypes.DeviceHeartbeat:
          return await this.heartbeat(envelope as Envelope<DeviceHeartbeat>);
        default:
          throw new PermanentFailure(`Unsupported message type "${envelope.type}"`);
      }
    } catch (error) {
      if (error instanceof CoreRejectedError && (error.status === 404 || error.status === 410)) {
        // The device was deleted or revoked after the message was queued, which is expected, so drop it.
        this.logger.warn(`Dropping ${envelope.type} ${envelope.id}: device no longer active (HTTP ${error.status})`);

        return;
      }

      if (error instanceof CoreRejectedError && error.permanent) {
        throw new PermanentFailure(`Core rejected ${envelope.type} ${envelope.id}: HTTP ${error.status} ${error.body}`, { cause: error });
      }

      throw error;
    }
  }

  private async ingest(envelope: Envelope<TelemetryReceived>): Promise<void> {
    const { deviceUuid, readings, ip, firmware } = envelope.data;
    const result = await this.core.ingestTelemetry(deviceUuid, { readings, ip, firmware }, envelope.correlationId);

    this.logger.log(`Stored ${result.accepted} reading(s) for ${deviceUuid} [${envelope.correlationId}]`);

    if (result.peak_us_aqi !== null && result.peak_recorded_at !== null && result.peak_us_aqi >= this.options.alertThreshold) {
      const category = aqiCategory(result.peak_us_aqi);
      const alert: AqiThresholdExceeded = {
        deviceUuid,
        deviceName: result.device.name,
        locationId: result.device.location_id,
        locationName: result.device.location_name,
        usAqi: result.peak_us_aqi,
        category: { key: category.key, label: category.label },
        recordedAt: result.peak_recorded_at,
      };

      // If this publish fails, the whole message is retried. Re-ingesting is harmless because core upserts.
      await this.broker.publish(Queues.alerts, createEnvelope(MessageTypes.AqiThresholdExceeded, alert, envelope.correlationId));
    }
  }

  private async heartbeat(envelope: Envelope<DeviceHeartbeat>): Promise<void> {
    const { deviceUuid, ip, firmware } = envelope.data;

    await this.core.heartbeat(deviceUuid, { ip, firmware }, envelope.correlationId);
  }
}
