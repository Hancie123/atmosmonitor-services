import { DefaultAzureCredential } from '@azure/identity';
import { ServiceBusClient, type ServiceBusReceiver, type ServiceBusSender } from '@azure/service-bus';
import { Logger } from '@nestjs/common';
import type { Envelope } from './contracts.js';
import {
  decodeEnvelope,
  describeError,
  PermanentFailure,
  retryDelayMs,
  sleep,
  type MessageBroker,
  type MessageHandler,
} from './message-broker.js';

export interface ServiceBusOptions {
  /** Shared-access connection string. Use it for local testing only. */
  connectionString?: string;
  /** Fully-qualified namespace, e.g. `atmos.servicebus.windows.net`. Authenticates with managed identity. */
  namespace?: string;
}

/**
 * Azure Service Bus driver.
 *
 * In Azure Container Apps it authenticates passwordlessly through the app's user-assigned
 * managed identity (DefaultAzureCredential reads AZURE_CLIENT_ID). The queue's
 * MaxDeliveryCount and built-in dead-letter sub-queue provide retry and DLQ semantics.
 */
export class ServiceBusBroker implements MessageBroker {
  readonly driver = 'servicebus';

  private readonly logger = new Logger(ServiceBusBroker.name);
  private readonly senders = new Map<string, ServiceBusSender>();
  private readonly receivers: ServiceBusReceiver[] = [];
  private client?: ServiceBusClient;
  private healthy = true;

  constructor(private readonly options: ServiceBusOptions) {}

  async connect(): Promise<void> {
    const { connectionString, namespace } = this.options;

    if (connectionString) {
      this.client = new ServiceBusClient(connectionString);
    } else if (namespace) {
      this.client = new ServiceBusClient(namespace, new DefaultAzureCredential());
    } else {
      throw new Error('Set SERVICEBUS_NAMESPACE (managed identity) or SERVICEBUS_CONNECTION_STRING');
    }
  }

  async publish(queue: string, envelope: Envelope): Promise<void> {
    await this.sender(queue).sendMessages({
      body: envelope,
      messageId: envelope.id,
      correlationId: envelope.correlationId,
      subject: envelope.type,
      contentType: 'application/json',
    });
  }

  async subscribe(queue: string, handler: MessageHandler, options: { concurrency?: number } = {}): Promise<void> {
    const receiver = this.requireClient().createReceiver(queue, { receiveMode: 'peekLock' });
    this.receivers.push(receiver);

    receiver.subscribe(
      {
        processMessage: async (message) => {
          const deliveryCount = message.deliveryCount ?? 1;

          try {
            await handler(decodeEnvelope(message.body), { deliveryCount });
            await receiver.completeMessage(message);
          } catch (error) {
            if (error instanceof PermanentFailure) {
              this.logger.error(`Dead-lettering message from ${queue}: ${error.message}`);
              await receiver.deadLetterMessage(message, {
                deadLetterReason: 'PermanentFailure',
                deadLetterErrorDescription: error.message.slice(0, 1000),
              });
            } else {
              this.logger.warn(`Retrying message from ${queue} (delivery ${deliveryCount}): ${describeError(error)}`);
              await sleep(Math.min(retryDelayMs(deliveryCount), 20_000));
              await receiver.abandonMessage(message);
            }
          }

          this.healthy = true;
        },
        processError: async ({ error, errorSource }) => {
          this.healthy = false;
          this.logger.error(`Service Bus ${errorSource} error on ${queue}: ${describeError(error)}`);
        },
      },
      { autoCompleteMessages: false, maxConcurrentCalls: options.concurrency ?? 10 },
    );

    this.logger.log(`Consuming ${queue} (concurrency ${options.concurrency ?? 10})`);
  }

  isHealthy(): boolean {
    return this.client !== undefined && this.healthy;
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.receivers.map((r) => r.close()), ...[...this.senders.values()].map((s) => s.close())]);
    await this.client?.close();
    this.client = undefined;
  }

  private sender(queue: string): ServiceBusSender {
    let sender = this.senders.get(queue);

    if (!sender) {
      sender = this.requireClient().createSender(queue);
      this.senders.set(queue, sender);
    }

    return sender;
  }

  private requireClient(): ServiceBusClient {
    if (!this.client) {
      throw new Error('Service Bus client is not connected');
    }

    return this.client;
  }
}
