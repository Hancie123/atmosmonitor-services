import { Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { env, envBool, envInt, optionalEnv } from '../common/env.js';
import { MessagingModule } from '../messaging/messaging.module.js';
import { ALERT_STORE, type AlertStore } from './alert-store.js';
import { AlertsConsumer, type AlertsOptions } from './alerts.consumer.js';
import { AlertsController } from './alerts.controller.js';
import { ALERTS_OPTIONS } from './alerts.tokens.js';
import { MySqlAlertStore } from './mysql-alert.store.js';
import { NOTIFIER, WebhookNotifier } from './notifier.js';

@Injectable()
class AlertStoreLifecycle implements OnApplicationShutdown {
  constructor(@Inject(ALERT_STORE) private readonly store: AlertStore) {}

  async onApplicationShutdown(): Promise<void> {
    await this.store.close();
  }
}

@Module({
  imports: [MessagingModule],
  controllers: [AlertsController],
  providers: [
    AlertsConsumer,
    AlertStoreLifecycle,
    {
      provide: ALERT_STORE,
      useFactory: (): Promise<AlertStore> =>
        MySqlAlertStore.connect({
          host: env('ALERTS_DB_HOST', 'localhost'),
          port: envInt('ALERTS_DB_PORT', 3306),
          user: env('ALERTS_DB_USERNAME', 'alerts'),
          password: env('ALERTS_DB_PASSWORD'),
          database: env('ALERTS_DB_DATABASE', 'alerts'),
          sslCaPath: optionalEnv('ALERTS_DB_SSL_CA'),
          createDatabase: envBool('ALERTS_DB_CREATE', false),
        }),
    },
    {
      provide: NOTIFIER,
      useFactory: () => new WebhookNotifier(optionalEnv('ALERT_WEBHOOK_URL')),
    },
    {
      provide: ALERTS_OPTIONS,
      useFactory: (): AlertsOptions => ({
        cooldownMs: envInt('ALERT_COOLDOWN_MINUTES', 60) * 60_000,
        concurrency: envInt('ALERTS_CONCURRENCY', 5),
      }),
    },
  ],
})
export class AlertsModule {}
