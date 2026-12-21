// One error shape for every error the API returns:
//   { "error": { "code": "VALIDATION_ERROR", "message": "..." } }
import type { ErrorRequestHandler, RequestHandler } from 'express';

// Throw (or pass to next) an AppError for any error the client should see.
export class AppError extends Error {
  override name = 'AppError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// Last route: anything no route matched.
export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found'));
};

// express.json() marks its own errors with a `type`.
function bodyParserError(error: unknown): AppError | null {
  if (typeof error !== 'object' || error === null || !('type' in error)) {
    return null;
  }
  if (error.type === 'entity.parse.failed') {
    return new AppError(400, 'VALIDATION_ERROR', 'Request body must be valid JSON');
  }
  if (error.type === 'entity.too.large') {
    return new AppError(400, 'VALIDATION_ERROR', 'Request body is too large');
  }
  return null;
}

// Registered last. Express sends every error here, including errors thrown in
// async handlers (Express 5 forwards rejected promises automatically).
export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    // Too late to send a JSON error; let Express close the connection.
    next(error);
    return;
  }

  const known = error instanceof AppError ? error : bodyParserError(error);
  if (known !== null) {
    res.status(known.status).json({ error: { code: known.code, message: known.message } });
    return;
  }

  // Unknown error: log the details on the server, tell the client nothing internal.
  console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
};
