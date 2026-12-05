import { Body, Controller, Get, Headers, HttpCode, HttpException, HttpStatus, Inject, Logger, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { createEnvelope, MessageTypes, type DeviceHeartbeat, type TelemetryReceived } from '../messaging/contracts.js';
import { MESSAGE_BROKER, type MessageBroker } from '../messaging/message-broker.js';
import { Queues } from '../messaging/messaging.module.js';
import { DeviceAuthGuard, type DeviceRequest } from './device-auth.guard.js';
import { RATE_LIMITER } from './ingestion.tokens.js';
import type { RateLimiter } from './rate-limiter.js';
import { validateTelemetry } from './telemetry-validator.js';

/**
 * Public device API: the same contract as core's /api/v1, so ESP32 firmware needs no change.
 *
 * Requests are validated and enqueued, then acknowledged with 202 Accepted in milliseconds.
 * Persistence happens asynchronously in the processor (queue-based load levelling), so a
 * burst of devices or a slow database never reaches the devices.
 */
@Controller('api/v1')
@UseGuards(DeviceAuthGuard)
export class TelemetryController {
  private readonly logger = new Logger(TelemetryController.name);

  constructor(
    @Inject(MESSAGE_BROKER) private readonly broker: MessageBroker,
    @Inject(RATE_LIMITER) private readonly rateLimiter: RateLimiter,
  ) {}

  /** GET /api/v1/device: identity, configuration and server time. Also records a heartbeat. */
  @Get('device')
  async show(@Req() request: DeviceRequest, @Res({ passthrough: true }) response: Response, @Headers('x-firmware-version') firmware?: string) {
    this.throttle(request, response);

    const heartbeat: DeviceHeartbeat = {
      deviceUuid: request.device.device.uuid,
      firmware: typeof firmware === 'string' ? firmware.slice(0, 40) : null,
      ip: request.ip ?? null,
      receivedAt: new Date().toISOString(),
    };

    await this.enqueue(createEnvelope(MessageTypes.DeviceHeartbeat, heartbeat, request.correlationId));

    return this.devicePayload(request);
  }

  /** POST /api/v1/telemetry: one reading or a batch of up to 100. */
  @Post('telemetry')
  @HttpCode(HttpStatus.ACCEPTED)
  async store(
    @Req() request: DeviceRequest,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
    @Headers('x-firmware-version') firmwareHeader?: string,
  ) {
    this.throttle(request, response);

    const result = validateTelemetry(body, firmwareHeader);

    if (!result.ok) {
      throw new HttpException({ message: 'The given data was invalid.', errors: result.errors }, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const message: TelemetryReceived = {
      deviceUuid: request.device.device.uuid,
      firmware: result.firmware,
      ip: request.ip ?? null,
      receivedAt: new Date().toISOString(),
      readings: result.readings,
    };

    await this.enqueue(createEnvelope(MessageTypes.TelemetryReceived, message, request.correlationId));

    return { accepted: result.readings.length, ...this.devicePayload(request) };
  }

  private throttle(request: DeviceRequest, response: Response): void {
    const decision = this.rateLimiter.hit(request.device.device.uuid);

    response.setHeader('X-RateLimit-Remaining', String(decision.remaining));

    if (!decision.allowed) {
      response.setHeader('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException({ message: 'Too Many Attempts.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async enqueue(envelope: ReturnType<typeof createEnvelope>): Promise<void> {
    try {
      await this.broker.publish(Queues.telemetry, envelope);
    } catch (error) {
      this.logger.error(`Failed to enqueue ${envelope.type} (${envelope.correlationId}): ${(error as Error).message}`);
      // The firmware keeps its buffer and retries on a non-2xx response, so no data is lost.
      throw new HttpException({ message: 'Service temporarily unavailable. Retry later.' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  private devicePayload(request: DeviceRequest) {
    const { device, report_interval_seconds } = request.device;

    return {
      device: { uuid: device.uuid, name: device.name, location_id: device.location_id },
      server_time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      report_interval_seconds,
    };
  }
}
