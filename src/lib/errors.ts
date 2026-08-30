export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, message: string, code = 'error', details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'Bad request', details?: unknown) {
    return new ApiError(400, message, 'bad_request', details);
  }
  static unauthorized(message = 'Not authenticated') {
    return new ApiError(401, message, 'unauthorized');
  }
  static forbidden(message = 'You do not have permission to do that') {
    return new ApiError(403, message, 'forbidden');
  }
  static notFound(message = 'Resource not found') {
    return new ApiError(404, message, 'not_found');
  }
  static conflict(message = 'Resource already exists') {
    return new ApiError(409, message, 'conflict');
  }
  static unprocessable(message = 'Unprocessable', details?: unknown) {
    return new ApiError(422, message, 'unprocessable', details);
  }
  static tooMany(message = 'Too many requests') {
    return new ApiError(429, message, 'rate_limited');
  }
  static internal(message = 'Something went wrong') {
    return new ApiError(500, message, 'internal_error');
  }
}
