/** Error with a stable machine-readable code; `details` is optional extra context. */
export class XgifError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'XgifError';
    this.code = code;
    this.details = details;
  }
}

export function isXgifError(err) {
  return err instanceof XgifError;
}

export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
