export class AppError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
  }
}

export function fail(statusCode: number, message: string, retryAfterSeconds?: number): never {
  throw new AppError(statusCode, message, retryAfterSeconds);
}
