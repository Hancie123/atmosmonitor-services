import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Header that carries one request's ID through gateway → service → queue → service → core. */
export const CORRELATION_HEADER = 'x-request-id';

export interface CorrelatedRequest extends Request {
  correlationId: string;
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function correlationIdFrom(value: unknown): string {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : randomUUID();
}

/**
 * Express middleware: reuses an incoming X-Request-ID (e.g. from the gateway) or creates one,
 * and echoes it back on the response.
 */
export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = correlationIdFrom(req.headers[CORRELATION_HEADER]);

  (req as CorrelatedRequest).correlationId = id;
  res.setHeader(CORRELATION_HEADER, id);
  next();
}
