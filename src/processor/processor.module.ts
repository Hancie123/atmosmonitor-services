import { Module } from '@nestjs/common';
import { envInt } from '../common/env.js';
import { HealthController } from '../common/health.controller.js';
import { CoreClientModule } from '../core-client/core-client.module.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { PROCESSOR_OPTIONS } from './processor.tokens.js';
import { TelemetryConsumer, type ProcessorOptions } from './telemetry.consumer.js';

@Module({
  imports: [MessagingModule, CoreClientModule],
  controllers: [HealthController],
  providers: [
    TelemetryConsumer,
    {
      provide: PROCESSOR_OPTIONS,
      useFactory: (): ProcessorOptions => ({
        alertThreshold: envInt('ALERT_AQI_THRESHOLD', 101),
        concurrency: envInt('PROCESSOR_CONCURRENCY', 10),
      }),
    },
  ],
})
export class ProcessorModule {}
