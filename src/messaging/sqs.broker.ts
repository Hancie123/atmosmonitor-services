import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
  type Message,
} from '@aws-sdk/client-sqs';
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

export interface SqsOptions {
  region?: string;
  /** Custom endpoint, e.g. LocalStack (`http://localhost:4566`). */
  endpoint?: string;
  /** Dead-letter queue name = queue name + suffix (created by Terraform with a redrive policy). */
  deadLetterSuffix: string;
}

/**
 * Amazon SQS driver.
 *
 * On ECS Fargate, credentials come from the task IAM role through the SDK's default provider
 * chain, so there are no keys in configuration. Long polling (20s) keeps request costs low. A
 * failed message's visibility timeout is shortened to an exponential backoff, and after the
 * redrive policy's maxReceiveCount SQS moves it to the DLQ.
 */
export class SqsBroker implements MessageBroker {
  readonly driver = 'sqs';

  private readonly logger = new Logger(SqsBroker.name);
  private readonly queueUrls = new Map<string, string>();
  private readonly pollers: Promise<void>[] = [];
  private readonly abort = new AbortController();
  private client?: SQSClient;
  private healthy = true;
  private closing = false;

  constructor(private readonly options: SqsOptions) {}

  async connect(): Promise<void> {
    this.client = new SQSClient({ region: this.options.region, endpoint: this.options.endpoint });
  }

  async publish(queue: string, envelope: Envelope): Promise<void> {
    await this.requireClient().send(
      new SendMessageCommand({
        QueueUrl: await this.queueUrl(queue),
        MessageBody: JSON.stringify(envelope),
        MessageAttributes: {
          type: { DataType: 'String', StringValue: envelope.type },
          correlationId: { DataType: 'String', StringValue: envelope.correlationId },
        },
      }),
    );
  }

  async subscribe(queue: string, handler: MessageHandler, options: { concurrency?: number } = {}): Promise<void> {
    const concurrency = options.concurrency ?? 10;
    const url = await this.queueUrl(queue);

    // SQS returns at most 10 messages per receive, so run enough pollers for the requested concurrency.
    for (let i = 0; i < Math.ceil(concurrency / 10); i++) {
      this.pollers.push(this.poll(queue, url, handler, Math.min(10, concurrency - i * 10)));
    }

    this.logger.log(`Consuming ${queue} (concurrency ${concurrency})`);
  }

  isHealthy(): boolean {
    return this.client !== undefined && this.healthy;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.abort.abort();
    await Promise.allSettled(this.pollers);
    this.client?.destroy();
    this.client = undefined;
  }

  private async poll(queue: string, url: string, handler: MessageHandler, batchSize: number): Promise<void> {
    while (!this.closing) {
      try {
        const { Messages = [] } = await this.requireClient().send(
          new ReceiveMessageCommand({
            QueueUrl: url,
            MaxNumberOfMessages: batchSize,
            WaitTimeSeconds: 20,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
          { abortSignal: this.abort.signal },
        );

        this.healthy = true;
        await Promise.all(Messages.map((message) => this.handle(queue, url, message, handler)));
      } catch (error) {
        if (this.closing) {
          return;
        }

        this.healthy = false;
        this.logger.error(`SQS receive failed on ${queue}: ${describeError(error)}`);
        await sleep(5_000);
      }
    }
  }

  private async handle(queue: string, url: string, message: Message, handler: MessageHandler): Promise<void> {
    const deliveryCount = Number(message.Attributes?.ApproximateReceiveCount ?? '1');
    const client = this.requireClient();

    try {
      await handler(decodeEnvelope(message.Body ?? ''), { deliveryCount });
      await client.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: message.ReceiptHandle }));
    } catch (error) {
      try {
        if (error instanceof PermanentFailure) {
          this.logger.error(`Dead-lettering message from ${queue}: ${error.message}`);
          await client.send(
            new SendMessageCommand({
              QueueUrl: await this.queueUrl(queue + this.options.deadLetterSuffix),
              MessageBody: message.Body ?? '',
              MessageAttributes: { reason: { DataType: 'String', StringValue: error.message.slice(0, 256) } },
            }),
          );
          await client.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: message.ReceiptHandle }));
        } else {
          this.logger.warn(`Retrying message from ${queue} (delivery ${deliveryCount}): ${describeError(error)}`);
          await client.send(
            new ChangeMessageVisibilityCommand({
              QueueUrl: url,
              ReceiptHandle: message.ReceiptHandle,
              VisibilityTimeout: Math.ceil(retryDelayMs(deliveryCount) / 1000),
            }),
          );
        }
      } catch (settleError) {
        // When the visibility timeout expires, SQS redelivers the message anyway.
        this.logger.warn(`Could not settle SQS message: ${describeError(settleError)}`);
      }
    }
  }

  private async queueUrl(name: string): Promise<string> {
    let url = this.queueUrls.get(name);

    if (!url) {
      const result = await this.requireClient().send(new GetQueueUrlCommand({ QueueName: name }));
      url = result.QueueUrl!;
      this.queueUrls.set(name, url);
    }

    return url;
  }

  private requireClient(): SQSClient {
    if (!this.client) {
      throw new Error('SQS client is not connected');
    }

    return this.client;
  }
}
