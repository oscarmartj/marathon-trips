import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthContext } from '../access/auth-context';

export interface ApiRequest extends Request {
  requestId: string;
  auth?: AuthContext;
  /** How the route's step-up permission was satisfied, set by AccessGuard; absent when the route needs none. */
  stepUp?: 'fresh_code' | 'session_mfa';
}

/**
 * Gives every request an id and the API's fixed security headers. The id is always ours: one sent as X-Request-Id is
 * ignored, so nobody can choose what the logs, the audit trail and the reference a customer quotes say (task 24.1).
 */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const id = randomUUID();
  (req as ApiRequest).requestId = id;
  res.setHeader('X-Request-Id', id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  // API responses are personal or live: never cached by browsers or proxies.
  res.setHeader('Cache-Control', 'no-store');
  next();
}
