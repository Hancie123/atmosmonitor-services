import { Logger } from '@nestjs/common';
import { connect, type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage, type RecoveringChannelModel } from 'amqplib';
import type { Envelope } from './contracts.js';
import {
  decodeEnvelope,
  describeError,
  encodeEnvelope,
  PermanentFailure,
  retryDelayMs,
  sleep,
  type MessageBroker,
  type MessageHandler,
} from './message-broker.js';

interface Subscription {
  queue: string;
  handler: MessageHandler;
  concurrency: number;
}

/**
 * RabbitMQ driver for local development (docker compose).
 *
 * It uses quorum queues so the broker counts deliveries (`x-delivery-limit`), and
 * dead-letters exhausted or rejected messages to `<queue>.dlq`, which mirrors the
 * MaxDeliveryCount and DLQ behaviour of Service Bus and SQS. Connection recovery is
 * built into amqplib: `setup` runs again after every reconnect.
 */
export class RabbitMqBroker implements MessageBroker {
  readonly driver = 'rabbitmq';

  private readonly logger = new Logger(RabbitMqBroker.name);
  private readonly subscriptions: Subscription[] = [];
  private readonly declared = new Set<string>();
  private model?: RecoveringChannelModel;
  private current?: ChannelModel;
  private publisher?: ConfirmChannel;
  private connected = false;

  constructor(
    private readonly url: string,
    private readonly maxDeliveries: number,
  ) {}

  async connect(): Promise<void> {
    this.model = await connect(this.url, {
      recovery: {
        initialMaxRetries: 15,
        maxDelay: 15_000,
        setup: (model: ChannelModel) => this.setup(model),
      },
    });

    this.model.on('disconnect', (error: Error) => {
      this.connected = false;
      this.logger.warn(`RabbitMQ connection lost: ${describeError(error)}`);
    });
  }

  async publish(queue: string, envelope: Envelope): Promise<void> {
    const channel = this.publisher;

    if (!this.connected || !channel) {
      throw new Error('RabbitMQ is not connected');
    }

    await this.declare(channel, queue);

    await new Promise<void>((resolve, reject) => {
      channel.sendToQueue(
        queue,
        encodeEnvelope(envelope),
        {
          persistent: true,
          contentType: 'application/json',
          messageId: envelope.id,
          correlationId: envelope.correlationId,
          type: envelope.type,
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  }

  async subscribe(queue: string, handler: MessageHandler, options: { concurrency?: number } = {}): Promise<void> {
    const subscription = { queue, handler, concurrency: options.concurrency ?? 10 };
    this.subscriptions.push(subscription);

    if (this.current) {
      await this.startConsumer(this.current, subscription);
    }
  }

  isHealthy(): boolean {
    return this.connected;
  }

  async close(): Promise<void> {
    this.connected = false;
    await this.model?.close();
  }

  private async setup(model: ChannelModel): Promise<void> {
    this.declared.clear();
    this.publisher = await model.createConfirmChannel();

    for (const subscription of this.subscriptions) {
      await this.startConsumer(model, subscription);
    }

    this.current = model;
    this.connected = true;
    this.logger.log('Connected to RabbitMQ');
  }

  private async declare(channel: Channel, queue: string): Promise<void> {
    if (this.declared.has(queue)) {
      return;
    }

    const deadLetterQueue = `${queue}.dlq`;

    await channel.assertQueue(deadLetterQueue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-delivery-limit': this.maxDeliveries,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': deadLetterQueue,
      },
    });

    this.declared.add(queue);
  }

  private async startConsumer(model: ChannelModel, { queue, handler, concurrency }: Subscription): Promise<void> {
    const channel = await model.createChannel();
    await this.declare(channel, queue);
    await channel.prefetch(concurrency);

    await channel.consume(queue, (message) => {
      if (message) {
        void this.handle(channel, message, handler, queue);
      }
    });

    this.logger.log(`Consuming ${queue} (prefetch ${concurrency})`);
  }

  private async handle(channel: Channel, message: ConsumeMessage, handler: MessageHandler, queue: string): Promise<void> {
    const deliveryCount = Number(message.properties.headers?.['x-delivery-count'] ?? 0) + 1;

    try {
      await handler(decodeEnvelope(message.content), { deliveryCount });
      channel.ack(message);
    } catch (error) {
      try {
        if (error instanceof PermanentFailure) {
          this.logger.error(`Dead-lettering message from ${queue}: ${error.message}`);
          channel.nack(message, false, false);
        } else {
          this.logger.warn(`Retrying message from ${queue} (delivery ${deliveryCount}): ${describeError(error)}`);
          await sleep(retryDelayMs(deliveryCount));
          channel.nack(message, false, true);
        }
      } catch (settleError) {
        // The channel closed while we waited, so the broker will redeliver the message anyway.
        this.logger.warn(`Could not settle message: ${describeError(settleError)}`);
      }
    }
  }
}
