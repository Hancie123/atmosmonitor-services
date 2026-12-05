import { Controller, Get, HttpException, HttpStatus, Inject } from '@nestjs/common';
import { MESSAGE_BROKER, type MessageBroker } from '../messaging/message-broker.js';

/**
 * Container probes:
 *   GET /health        liveness: the process is up (used by load balancer health checks)
 *   GET /health/ready  readiness: the broker connection is healthy
 */
@Controller('health')
export class HealthController {
  constructor(@Inject(MESSAGE_BROKER) private readonly broker: MessageBroker) {}

  @Get()
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  ready() {
    const healthy = this.broker.isHealthy();
    const body = { status: healthy ? 'ok' : 'degraded', checks: { broker: { driver: this.broker.driver, status: healthy ? 'ok' : 'fail' } } };

    if (!healthy) {
      throw new HttpException(body, HttpStatus.SERVICE_UNAVAILABLE);
    }

    return body;
  }
}
