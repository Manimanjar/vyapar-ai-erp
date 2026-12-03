export type ErrorCode =
  | "UNKNOWN_ERROR"
  | "NETWORK_ERROR"
  | "VALIDATION_ERROR"
  | "STORAGE_ERROR"
  | "SYNC_CONFLICT"
  | "AUTH_ERROR";

export interface AppErrorOptions {
  code?: ErrorCode;
  cause?: unknown;
  recoverable?: boolean;
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly recoverable: boolean;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = options.code ?? "UNKNOWN_ERROR";
    this.recoverable = options.recoverable ?? true;
  }
}

export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof Error) {
    return new AppError(error.message, {
      code: "UNKNOWN_ERROR",
      cause: error,
      recoverable: true,
    });
  }
  if (typeof error === "string") {
    return new AppError(error, {
      code: "UNKNOWN_ERROR",
      recoverable: true,
    });
  }
  return new AppError("An unexpected error occurred.", {
    code: "UNKNOWN_ERROR",
    cause: error,
    recoverable: true,
  });
}
