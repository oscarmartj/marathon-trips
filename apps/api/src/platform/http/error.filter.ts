import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { isCustomerErasedError, isTransactionTimeout } from '../database/transaction';
import { readSafely, traces } from '../errors/error-trace';
import { AppError } from '../errors/safe-error';
import { ApiError } from './api-error';
import type { ApiRequest } from './request-context';

/** The route's template (`/admin/bookings/:id`), never the address: that holds ids, and a query string anything at all. */
const routeOf = (req: ApiRequest): string => {
  const path = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? path : '(no route)';
};
/**
 * The 4xx of a request the body parser refused (unknown charset or encoding, broken gzip, too large, too many fields), or
 * null. Those errors are not HttpExceptions; logged as failures of ours, any visitor could fill the log (task 24.1). Only
 * before a route is matched: the parsers run there, and an error with a `status` from inside a route is our failure.
 */
const parserStatus = (err: unknown, req: ApiRequest): number | null => {
  const status = req.route === undefined && err instanceof Error ? (err as { status?: unknown }).status : null;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
};
const actorKind = (req: ApiRequest): string => (req.auth ? (req.auth.via === 'api_key' ? 'api_key' : req.auth.kind) : 'none');

/**
 * Every error leaves the API as { code, message } with fixed text: no stack, no request values, no database detail
 * (plan 4.1). Validation errors list the paths that failed, never the values. Task 24.1: an unexpected one is logged with
 * its route, request id and stack, and the answer carries the request id for the customer to quote.
 */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(err: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const { status, body, headers } = this.describe(err, http.getRequest<ApiRequest>());
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(status).json(body);
  }

  private describe(err: unknown, req: ApiRequest): { status: number; body: Record<string, unknown>; headers: Record<string, string> } {
    if (err instanceof ApiError) return { status: err.status, body: { ...err.details, code: err.code, message: err.message }, headers: err.headers };
    if (err instanceof ZodError) {
      const fields = [...new Set(err.issues.map((i) => i.path.join('.') || '(body)'))];
      return { status: 422, body: { code: 'validation_failed', message: 'Some fields are not valid', fields }, headers: {} };
    }
    if (err instanceof HttpException) {
      const status = err.getStatus();
      const code = status === 404 ? 'not_found' : status === 405 ? 'method_not_allowed' : status === 413 ? 'payload_too_large' : status < 500 ? 'bad_request' : 'unexpected_error';
      return { status, body: { code, message: status === 404 ? 'Not found' : 'The request could not be processed' }, headers: {} };
    }
    const refused = readSafely(() => parserStatus(err, req), null);
    if (refused !== null) return { status: refused, body: refused === 413 ? { code: 'payload_too_large', message: 'The request is too large' } : refused === 415 ? { code: 'unsupported_media_type', message: 'The body is in a format or encoding that is not accepted' } : { code: 'bad_request', message: 'The request could not be processed' }, headers: {} };
    if (readSafely(() => isCustomerErasedError(err), false)) return { status: 409, body: { code: 'customer_closed', message: 'This account is closed' }, headers: {} };
    const unexpected = { code: 'unexpected_error', message: 'An unexpected error occurred' };
    if (err instanceof AppError) return { status: 500, body: unexpected, headers: {} };
    // Out of time is load, but the work may or may not have been done, so the answer does not say. Still an ERROR in the log.
    const timedOut = readSafely(() => isTransactionTimeout(err), false);
    const status = timedOut ? 503 : 500;
    traces.write((line) => this.logger.error(line), 'unhandled error', { status, requestId: req.requestId, method: req.method, route: routeOf(req), actor: actorKind(req) }, err);
    return timedOut
      ? { status, body: { code: 'outcome_unconfirmed', message: 'We could not confirm this. Check before trying again.', requestId: req.requestId }, headers: { 'Retry-After': '5' } }
      : { status, body: { ...unexpected, requestId: req.requestId }, headers: {} };
  }
}
