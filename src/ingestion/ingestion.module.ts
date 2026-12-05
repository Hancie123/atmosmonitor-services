import { Module } from '@nestjs/common';
import { CircuitBreaker } from '../common/circuit-breaker.js';
import { envInt } from '../common/env.js';
import { HealthController } from '../common/health.controller.js';
import { CORE_CLIENT, type CoreClient } from '../core-client/core-client.js';
import { CoreClientModule } from '../core-client/core-client.module.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { DeviceAuthGuard } from './device-auth.guard.js';
import { DEVICE_AUTHENTICATOR, DeviceAuthenticator } from './device-authenticator.js';
import { RATE_LIMITER } from './ingestion.tokens.js';
import { RateLimiter } from './rate-limiter.js';
import { TelemetryController } from './telemetry.controller.js';

@Module({
  imports: [MessagingModule, CoreClientModule],
  controllers: [TelemetryController, HealthController],
  providers: [
    DeviceAuthGuard,
    {
      provide: DEVICE_AUTHENTICATOR,
      inject: [CORE_CLIENT],
      useFactory: (core: CoreClient) =>
        new DeviceAuthenticator(core, {
          ttlMs: envInt('AUTH_CACHE_TTL_SECONDS', 60) * 1000,
          negativeTtlMs: envInt('AUTH_NEGATIVE_CACHE_TTL_SECONDS', 10) * 1000,
          staleTtlMs: envInt('AUTH_STALE_TTL_SECONDS', 900) * 1000,
          maxEntries: envInt('AUTH_CACHE_MAX_ENTRIES', 10_000),
          breaker: new CircuitBreaker({
            failureThreshold: envInt('CORE_BREAKER_FAILURES', 5),
            resetTimeoutMs: envInt('CORE_BREAKER_RESET_SECONDS', 15) * 1000,
          }),
        }),
    },
    {
      provide: RATE_LIMITER,
      useFactory: () => new RateLimiter(envInt('DEVICE_RATE_LIMIT', 30)),
    },
  ],
})
export class IngestionModule {}
