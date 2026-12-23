export type ErrorCode =
  | 'USAGE'
  | 'INVALID_URL'
  | 'NOT_FOUND'
  | 'NO_GIF'
  | 'UPSTREAM'
  | 'DEPENDENCY'
  | 'DOWNLOAD'
  | 'CONVERT'
  | 'IO';

/** Exit codes used by the CLI. */
export const EXIT_CODES: Record<ErrorCode, number> = {
  USAGE: 2,
  INVALID_URL: 2,
  NOT_FOUND: 3,
  NO_GIF: 3,
  UPSTREAM: 4,
  DEPENDENCY: 5,
  DOWNLOAD: 6,
  CONVERT: 6,
  IO: 6,
};

export class XgifError extends Error {
  readonly code: ErrorCode;
  readonly details?: string;

  constructor(code: ErrorCode, message: string, details?: string) {
    super(message);
    this.name = 'XgifError';
    this.code = code;
    this.details = details;
  }
}

export function isXgifError(err: unknown): err is XgifError {
  return err instanceof XgifError;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
