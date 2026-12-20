'use strict';

/**
 * One error shape for the whole API:
 *   { "error": { "code": "SOME_CODE", "message": "human readable", "details": [...] } }
 */

class ApiError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code machine readable code
   * @param {string} message human readable message
   * @param {Array<{path: string, message: string}>} [details] field errors (validation only)
   * @param {object} [meta] structured extras, e.g. { requestId } or { limit, retryAfterSeconds }
   */
  constructor(status, code, message, details, meta) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
    if (meta !== undefined) this.meta = meta;
  }

  static badRequest(message = 'Bad request', details) {
    return new ApiError(400, 'BAD_REQUEST', message, details);
  }
  static validation(message = 'Validation failed', details) {
    return new ApiError(400, 'VALIDATION_ERROR', message, details);
  }
  static unauthorized(message = 'Authentication required', code = 'UNAUTHORIZED') {
    return new ApiError(401, code, message);
  }
  static forbidden(message = 'You are not allowed to do this', code = 'FORBIDDEN') {
    return new ApiError(403, code, message);
  }
  static notFound(message = 'Resource not found', code = 'NOT_FOUND') {
    return new ApiError(404, code, message);
  }
  static conflict(message = 'Resource already exists', code = 'CONFLICT') {
    return new ApiError(409, code, message);
  }
  static payloadTooLarge(message = 'Payload too large', code = 'PAYLOAD_TOO_LARGE') {
    return new ApiError(413, code, message);
  }
  static unsupportedMedia(message = 'Unsupported media type', code = 'UNSUPPORTED_MEDIA_TYPE') {
    return new ApiError(415, code, message);
  }
  static tooManyRequests(message = 'Too many requests, slow down') {
    return new ApiError(429, 'RATE_LIMITED', message);
  }
  static internal(message = 'Internal server error', code = 'INTERNAL_ERROR') {
    return new ApiError(500, code, message);
  }
}

/** Wrap an async route so rejected promises reach the error handler. */
function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `No route matches ${req.method} ${req.path}`,
      requestId: req.id,
    },
  });
}

/* eslint-disable no-unused-vars */
function errorHandler(err, req, res, next) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Internal server error';
  let details;
  let meta;

  if (err instanceof ApiError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
    meta = err.meta;
  } else if (err && err.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body is not valid JSON';
  } else if (err && err.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else if (err && err.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    code = 'FILE_TOO_LARGE';
    message = 'Uploaded file is larger than the allowed limit';
  } else if (err && err.code === 'LIMIT_UNEXPECTED_FILE') {
    status = 400;
    code = 'UNEXPECTED_FILE_FIELD';
    message = 'Unexpected file field. Send the file in the "file" field.';
  } else if (err && typeof err.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT')) {
    status = 409;
    code = 'CONFLICT';
    message = 'The request conflicts with existing data';
  }

  if (status >= 500) {
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({
      level: 'error',
      msg: 'unhandled_error',
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      error: err && err.stack ? err.stack.split('\n').slice(0, 6).join(' | ') : String(err),
    }));
  }

  const body = { error: { code, message, requestId: req.id } };
  if (details !== undefined) body.error.details = details;
  if (meta !== undefined) body.error.meta = meta;
  res.status(status).json(body);
}

module.exports = { ApiError, asyncHandler, errorHandler, notFoundHandler };
