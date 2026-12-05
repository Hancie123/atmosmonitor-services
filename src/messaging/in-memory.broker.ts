import type { Envelope } from './contracts.js';
import { PermanentFailure, type MessageBroker, type MessageHandler } from './message-broker.js';

/**
 * In-process broker with the same delivery semantics as the real drivers.
 * Used by tests, and by `BROKER_DRIVER=memory` to run a single service without infrastructure.
 */
export class InMemoryBroker implements MessageBroker {
  readonly driver = 'memory';
  readonly published: Array<{ queue: string; envelope: Envelope }> = [];
  readonly deadLettered: Array<{ queue: string; envelope: Envelope; reason: string }> = [];

  private readonly handlers = new Map<string, MessageHandler>();
  private readonly pending = new Set<Promise<void>>();
  private healthy = true;

  constructor(private readonly maxDeliveries = 5) {}

  async connect(): Promise<void> {}

  async publish(queue: string, envelope: Envelope): Promise<void> {
    if (!this.healthy) {
      throw new Error('Broker unavailable');
    }

    this.published.push({ queue, envelope });

    const handler = this.handlers.get(queue);

    if (handler) {
      const delivery = this.deliver(queue, envelope, handler).finally(() => this.pending.delete(delivery));
      this.pending.add(delivery);
    }
  }

  async subscribe(queue: string, handler: MessageHandler): Promise<void> {
    this.handlers.set(queue, handler);
  }

  isHealthy(): boolean {
    return this.healthy;
  }

  /** Test helper: simulate a broker outage. */
  setHealthy(healthy: boolean): void {
    this.healthy = healthy;
  }

  /** Test helper: wait until every in-flight delivery (including retries) has settled. */
  async drain(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  async close(): Promise<void> {
    await this.drain();
    this.handlers.clear();
  }

  private async deliver(queue: string, envelope: Envelope, handler: MessageHandler): Promise<void> {
    for (let deliveryCount = 1; deliveryCount <= this.maxDeliveries; deliveryCount++) {
      try {
        await handler(envelope, { deliveryCount });

        return;
      } catch (error) {
        if (error instanceof PermanentFailure) {
          this.deadLettered.push({ queue, envelope, reason: error.message });

          return;
        }
      }
    }

    this.deadLettered.push({ queue, envelope, reason: 'max deliveries exceeded' });
  }
}
