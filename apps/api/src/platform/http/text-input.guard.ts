import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { isStorableText } from '@mt/shared';
import { ApiError } from './api-error';

/** Headers whose text the application keeps. Cookies and Authorization are only compared by hash. */
export const KEPT_HEADERS = ['idempotency-key', 'user-agent'] as const;

export interface CallerInput {
  body?: unknown;
  query?: unknown;
  params?: unknown;
  headers: Record<string, unknown>;
}

/** True when every string in the value, object keys included, can be stored. Iterative: depth cannot exhaust the stack. */
function isStorable(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string') {
      if (!isStorableText(next)) return false;
    } else if (typeof next === 'object' && next !== null && !ArrayBuffer.isView(next)) {
      // A Buffer is the exact bytes of a raw-body route, not text.
      for (const [key, inner] of Object.entries(next)) {
        if (!isStorableText(key)) return false;
        pending.push(inner);
      }
    }
  }
  return true;
}

/** Refuses the request; nothing is stripped or replaced, so what is stored is always what was sent. */
export function assertStorableRequest(req: CallerInput): void {
  const values = [req.body, req.query, req.params, ...KEPT_HEADERS.map((h) => req.headers[h])];
  if (!values.every(isStorable)) throw new ApiError(400, 'invalid_text', 'The request holds text that cannot be accepted');
}

/**
 * Task 24.12: the one place the API applies the rule, to the body, query and path of every route. A guard and not a pipe,
 * because guards that run later already look records up by a path parameter.
 */
@Injectable()
export class TextInputGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.getType() === 'http') assertStorableRequest(context.switchToHttp().getRequest<CallerInput>());
    return true;
  }
}
