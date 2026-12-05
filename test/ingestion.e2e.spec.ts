import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { correlationMiddleware } from '../src/common/correlation.js';
import { CORE_CLIENT, CoreUnavailableError } from '../src/core-client/core-client.js';
import { RATE_LIMITER } from '../src/ingestion/ingestion.tokens.js';
import { IngestionModule } from '../src/ingestion/ingestion.module.js';
import { RateLimiter } from '../src/ingestion/rate-limiter.js';
import { MessageTypes } from '../src/messaging/contracts.js';
import { InMemoryBroker } from '../src/messaging/in-memory.broker.js';
import { MESSAGE_BROKER } from '../src/messaging/message-broker.js';

const TOKEN = 'atm_testtokentesttokentesttokentesttoken12';

describe('Ingestion API (e2e)', () => {
  let app: INestApplication;
  let broker: InMemoryBroker;
  let authenticate: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    broker = new InMemoryBroker();
    authenticate = vi.fn(async (token: string) =>
      token === TOKEN ? { device: { uuid: 'd-1', name: 'Roof sensor', location_id: 7 }, report_interval_seconds: 60 } : null,
    );

    const moduleRef = await Test.createTestingModule({ imports: [IngestionModule] })
      .overrideProvider(MESSAGE_BROKER)
      .useValue(broker)
      .overrideProvider(CORE_CLIENT)
      .useValue({ authenticate })
      .overrideProvider(RATE_LIMITER)
      .useValue(new RateLimiter(3))
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.use(correlationMiddleware);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (body: object, token = TOKEN) =>
    request(app.getHttpServer()).post('/api/v1/telemetry').set('Authorization', `Bearer ${token}`).set('X-Request-ID', 'req-123').send(body);

  it('accepts telemetry with 202 and enqueues it with the correlation id', async () => {
    const response = await post({ pm2_5: 35.4, temperature: 21.5 }).set('X-Firmware-Version', '1.2.0').expect(202);

    expect(response.body).toMatchObject({ accepted: 1, device: { uuid: 'd-1' }, report_interval_seconds: 60 });
    expect(response.body.server_time).toMatch(/Z$/);
    expect(response.headers['x-request-id']).toBe('req-123');

    expect(broker.published).toHaveLength(1);
    expect(broker.published[0]).toMatchObject({
      queue: 'telemetry',
      envelope: {
        type: MessageTypes.TelemetryReceived,
        correlationId: 'req-123',
        data: { deviceUuid: 'd-1', firmware: '1.2.0', readings: [{ pm2_5: 35.4, temperature: 21.5 }] },
      },
    });
  });

  it('rejects missing and unknown tokens with 401 and WWW-Authenticate', async () => {
    await request(app.getHttpServer()).post('/api/v1/telemetry').send({ pm2_5: 1 }).expect(401).expect('WWW-Authenticate', /Bearer/);
    await post({ pm2_5: 1 }, 'atm_wrong').expect(401);

    expect(broker.published).toHaveLength(0);
  });

  it('returns 422 with field errors for invalid payloads', async () => {
    const response = await post({ pm2_5: -5, humidity: 140 }).expect(422);

    expect(Object.keys(response.body.errors)).toEqual(['readings.0.pm2_5', 'readings.0.humidity']);
    expect(broker.published).toHaveLength(0);
  });

  it('records a heartbeat on GET /api/v1/device', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/device')
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(200)
      .expect((response) => expect(response.body.device.name).toBe('Roof sensor'));

    expect(broker.published[0]!.envelope.type).toBe(MessageTypes.DeviceHeartbeat);
  });

  it('rate-limits per device', async () => {
    await post({ pm2_5: 1 }).expect(202);
    await post({ pm2_5: 1 }).expect(202);
    await post({ pm2_5: 1 }).expect(202);
    await post({ pm2_5: 1 }).expect(429).expect('Retry-After', /\d+/);
  });

  it('returns 503 when the queue is unavailable so the device retries later', async () => {
    broker.setHealthy(false);

    await post({ pm2_5: 1 }).expect(503);
    await request(app.getHttpServer()).get('/health/ready').expect(503);
    await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('returns 503 when core cannot authenticate an unknown token', async () => {
    authenticate.mockRejectedValue(new CoreUnavailableError('down'));

    await post({ pm2_5: 1 }).expect(503).expect('Retry-After', '30');
  });
});
