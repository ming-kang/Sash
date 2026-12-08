export const USER_AGENT = "sash-cli (https://github.com/ming-kang/Sash)";
export const ERROR_BODY_LIMIT = 32 * 1024;

export class RequestDeadlineError extends Error {
  constructor(readonly deadlineMs: number) {
    super(`HTTP request deadline exceeded after ${deadlineMs}ms`);
    this.name = "RequestDeadlineError";
  }
}

export function isRequestDeadlineError(error: unknown): error is RequestDeadlineError {
  return error instanceof RequestDeadlineError;
}

export function positiveTimeout(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return resolved;
}
