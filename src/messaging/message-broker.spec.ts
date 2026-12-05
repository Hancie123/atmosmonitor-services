import { createEnvelope } from './contracts.js';
import { InMemoryBroker } from './in-memory.broker.js';
import { decodeEnvelope, PermanentFailure, retryDelayMs } from './message-broker.js';

describe('message envelopes', () => {
  it('round-trips through Buffer, string and object bodies', () => {
    const envelope = createEnvelope('telemetry.received', { deviceUuid: 'd-1' }, 'corr');

    expect(decodeEnvelope(Buffer.from(JSON.stringify(envelope)))).toEqual(envelope);
    expect(decodeEnvelope(JSON.stringify(envelope))).toEqual(envelope);
    expect(decodeEnvelope(envelope)).toEqual(envelope);
  });

  it('treats malformed bodies as permanent failures', () => {
    expect(() => decodeEnvelope('{not json')).toThrow(PermanentFailure);
    expect(() => decodeEnvelope({ hello: 'world' })).toThrow(PermanentFailure);
  });

  it('backs off exponentially with a cap', () => {
    expect([1, 2, 3, 10].map(retryDelayMs)).toEqual([1000, 2000, 4000, 30_000]);
  });
});

describe('InMemoryBroker', () => {
  it('dead-letters after max deliveries and on permanent failures', async () => {
    const broker = new InMemoryBroker(3);
    const handler = vi.fn().mockRejectedValue(new Error('transient'));
    await broker.subscribe('q', handler);

    await broker.publish('q', createEnvelope('t', {}, 'c1'));
    await broker.drain();

    expect(handler).toHaveBeenCalledTimes(3);
    expect(broker.deadLettered[0]!.reason).toBe('max deliveries exceeded');

    handler.mockReset().mockRejectedValue(new PermanentFailure('bad'));
    await broker.publish('q', createEnvelope('t', {}, 'c2'));
    await broker.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(broker.deadLettered[1]!.reason).toBe('bad');
  });
});
