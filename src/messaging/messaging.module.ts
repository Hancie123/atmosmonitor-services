import { Global, Inject, Injectable, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { env, envInt, optionalEnv } from '../common/env.js';
import { InMemoryBroker } from './in-memory.broker.js';
import { MESSAGE_BROKER, type MessageBroker } from './message-broker.js';
import { RabbitMqBroker } from './rabbitmq.broker.js';
import { ServiceBusBroker } from './service-bus.broker.js';
import { SqsBroker } from './sqs.broker.js';

/** Logical queue names. They can be overridden per environment (for example with an `atmos-` prefix on AWS). */
export const Queues = {
  get telemetry(): string {
    return env('QUEUE_TELEMETRY', 'telemetry');
  },
  get alerts(): string {
    return env('QUEUE_ALERTS', 'alerts');
  },
};

/**
 * Picks the broker adapter from BROKER_DRIVER. This is the only place that knows which
 * cloud the service is running on.
 */
export function createBroker(): MessageBroker {
  const driver = env('BROKER_DRIVER', 'rabbitmq');
  const maxDeliveries = envInt('BROKER_MAX_DELIVERIES', 5);

  switch (driver) {
    case 'rabbitmq':
      return new RabbitMqBroker(env('RABBITMQ_URL', 'amqp://guest:guest@localhost:5672'), maxDeliveries);
    case 'servicebus':
      return new ServiceBusBroker({
        connectionString: optionalEnv('SERVICEBUS_CONNECTION_STRING'),
        namespace: optionalEnv('SERVICEBUS_NAMESPACE'),
      });
    case 'sqs':
      return new SqsBroker({
        region: optionalEnv('AWS_REGION'),
        endpoint: optionalEnv('SQS_ENDPOINT'),
        deadLetterSuffix: env('SQS_DLQ_SUFFIX', '-dlq'),
      });
    case 'memory':
      return new InMemoryBroker(maxDeliveries);
    default:
      throw new Error(`Unknown BROKER_DRIVER "${driver}" (expected rabbitmq, servicebus, sqs or memory)`);
  }
}

@Injectable()
class BrokerLifecycle implements OnApplicationShutdown {
  private readonly logger = new Logger('Messaging');

  constructor(@Inject(MESSAGE_BROKER) private readonly broker: MessageBroker) {}

  async onApplicationShutdown(): Promise<void> {
    this.logger.log(`Closing ${this.broker.driver} broker`);
    await this.broker.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: MESSAGE_BROKER,
      useFactory: async (): Promise<MessageBroker> => {
        const broker = createBroker();
        await broker.connect();
        new Logger('Messaging').log(`Using ${broker.driver} broker`);

        return broker;
      },
    },
    BrokerLifecycle,
  ],
  exports: [MESSAGE_BROKER],
})
export class MessagingModule {}
