import { isEnvelope, type Envelope } from './contracts.js';

export const MESSAGE_BROKER = Symbol('MESSAGE_BROKER');

export interface DeliveryContext {
  /** 1 on the first delivery and incremented on each redelivery. */
  deliveryCount: number;
}

export type MessageHandler = (envelope: Envelope, context: DeliveryContext) => Promise<void>;

export interface SubscribeOptions {
  /** Maximum messages processed in parallel by this replica. */
  concurrency?: number;
}

/**
 * Cloud-agnostic queue abstraction (port and adapters). Drivers: RabbitMQ (local),
 * Azure Service Bus, Amazon SQS and in-memory (tests).
 *
 * Delivery semantics are the same across drivers: at least once.
 *  - handler resolves                  → message is acknowledged and removed
 *  - handler throws PermanentFailure   → message is dead-lettered immediately
 *  - handler throws anything else      → message is redelivered; after the queue's
 *                                         max delivery count it is dead-lettered
 * Handlers must therefore be idempotent.
 */
export interface MessageBroker {
  readonly driver: string;
  connect(): Promise<void>;
  publish(queue: string, envelope: Envelope): Promise<void>;
  subscribe(queue: string, handler: MessageHandler, options?: SubscribeOptions): Promise<void>;
  isHealthy(): boolean;
  close(): Promise<void>;
}

/** Thrown by handlers for messages that can never succeed (e.g. failed validation). */
export class PermanentFailure extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentFailure';
  }
}

export function encodeEnvelope(envelope: Envelope): Buffer {
  return Buffer.from(JSON.stringify(envelope), 'utf8');
}

/** Parses a raw body; malformed messages become PermanentFailure so they go straight to the DLQ. */
export function decodeEnvelope(raw: unknown): Envelope {
  let value = raw;

  if (Buffer.isBuffer(value)) {
    value = value.toString('utf8');
  }

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (error) {
      throw new PermanentFailure('Message body is not valid JSON', { cause: error });
    }
  }

  if (!isEnvelope(value)) {
    throw new PermanentFailure('Message body is not a valid envelope');
  }

  return value;
}

/** Exponential backoff before a failed message becomes visible again: 1s, 2s, 4s … capped at 30s. */
export function retryDelayMs(deliveryCount: number): number {
  return Math.min(1000 * 2 ** Math.max(0, deliveryCount - 1), 30_000);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
