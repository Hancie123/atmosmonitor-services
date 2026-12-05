import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { CorrelatedRequest } from '../common/correlation.js';
import type { AuthenticatedDevice } from '../core-client/core-client.js';
import { AuthenticationUnavailableError, DEVICE_AUTHENTICATOR, DeviceAuthenticator } from './device-authenticator.js';

export const TOKEN_PREFIX = 'atm_';

export interface DeviceRequest extends CorrelatedRequest {
  device: AuthenticatedDevice;
}

/**
 * Authenticates ESP32 devices by `Authorization: Bearer atm_…`. The response contract
 * (401 + WWW-Authenticate) matches the core service's AuthenticateDevice middleware.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(@Inject(DEVICE_AUTHENTICATOR) private readonly authenticator: DeviceAuthenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<DeviceRequest>();
    const response = http.getResponse<Response>();

    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

    let device: AuthenticatedDevice | null = null;

    if (token.startsWith(TOKEN_PREFIX) && token.length <= 200) {
      try {
        device = await this.authenticator.authenticate(token, request.correlationId);
      } catch (error) {
        if (error instanceof AuthenticationUnavailableError) {
          response.setHeader('Retry-After', '30');
          throw new HttpException({ message: 'Service temporarily unavailable. Retry later.' }, HttpStatus.SERVICE_UNAVAILABLE);
        }

        throw error;
      }
    }

    if (!device) {
      response.setHeader('WWW-Authenticate', 'Bearer realm="atmosmonitor-devices"');
      throw new HttpException({ message: 'Invalid or revoked device token.' }, HttpStatus.UNAUTHORIZED);
    }

    request.device = device;

    return true;
  }
}
