import { Controller, Get, HttpException, HttpStatus, Inject, Query } from '@nestjs/common';
import { MESSAGE_BROKER, type MessageBroker } from '../messaging/message-broker.js';
import { ALERT_STORE, presentAlert, type AlertStore } from './alert-store.js';

/**
 * Internal read API. Core's admin dashboard calls it; it is not exposed through the gateway.
 */
@Controller()
export class AlertsController {
  constructor(
    @Inject(ALERT_STORE) private readonly store: AlertStore,
    @Inject(MESSAGE_BROKER) private readonly broker: MessageBroker,
  ) {}

  /** GET /api/alerts?limit=20: most recent alerts first. */
  @Get('api/alerts')
  async index(@Query('limit') limit?: string) {
    const parsed = Number.parseInt(limit ?? '20', 10);
    const alerts = await this.store.recent(Number.isFinite(parsed) ? Math.max(1, Math.min(100, parsed)) : 20);

    return { data: alerts.map(presentAlert) };
  }

  @Get('health')
  live() {
    return { status: 'ok' };
  }

  @Get('health/ready')
  async ready() {
    let database = 'ok';

    try {
      await this.store.ping();
    } catch {
      database = 'fail';
    }

    const broker = this.broker.isHealthy() ? 'ok' : 'fail';
    const healthy = database === 'ok' && broker === 'ok';
    const body = { status: healthy ? 'ok' : 'degraded', checks: { database: { status: database }, broker: { driver: this.broker.driver, status: broker } } };

    if (!healthy) {
      throw new HttpException(body, HttpStatus.SERVICE_UNAVAILABLE);
    }

    return body;
  }
}
