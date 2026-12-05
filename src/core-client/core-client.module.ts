import { Module } from '@nestjs/common';
import { env, envInt } from '../common/env.js';
import { CORE_CLIENT, CoreClient } from './core-client.js';

@Module({
  providers: [
    {
      provide: CORE_CLIENT,
      useFactory: () =>
        new CoreClient({
          baseUrl: env('CORE_URL', 'http://core:8080'),
          token: env('ATMOS_INTERNAL_TOKEN'),
          timeoutMs: envInt('CORE_TIMEOUT_MS', 3000),
        }),
    },
  ],
  exports: [CORE_CLIENT],
})
export class CoreClientModule {}
