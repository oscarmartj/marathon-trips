import { Logger } from '@nestjs/common';
import { ApiError } from '../http/api-error';
import { traces } from './error-trace';

const logger = new Logger('Console');

/**
 * Task 24.11: a console command that fails leaves one line, as a request or a job does. An `ApiError` is a refusal the
 * operator is told about on screen and writes nothing. `command` is the name of a command, never an argument of one.
 */
export function traceCommandFailure(command: string, err: unknown): void {
  if (err instanceof ApiError) return;
  traces.write((line) => logger.error(line), 'command failed', { command }, err);
}
