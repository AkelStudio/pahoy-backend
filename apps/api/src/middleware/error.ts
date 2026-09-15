import { AppError, BadRequest, InternalError } from "@pahoy/shared";
import type { ErrorRequestHandler, Request } from "express";
import { logger } from "../logger.js";

/**
 * Central error middleware (design §7 / NFR-2): serializes any thrown error to
 * the standard `{ error: { code, message, details?, currentVersion?, requestId } }`
 * envelope. `AppError` → its status/code; body-parser SyntaxError (malformed
 * JSON) → 400; anything else → 500 INTERNAL_ERROR (no internals leaked; full
 * detail logged server-side with the request id).
 */
export const errorMiddleware: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next,
) => {
  const requestId = req.requestId;

  // Malformed JSON body → 400 BAD_REQUEST (NFR-2). body-parser throws an error
  // with `status = 400` and `type = 'entity.parse.failed'` (may be a
  // SyntaxError subclass). Detect via the body-parser marker rather than the
  // message.
  const parseError = err as { type?: string; status?: number } | null;
  const isBodyParseError =
    !!parseError &&
    (parseError.type === "entity.parse.failed" ||
      (parseError.status === 400 &&
        parseError instanceof Error &&
        /Unexpected token|Unexpected end|Expected property|JSON/.test(parseError.message)));

  if (isBodyParseError) {
    const error = new BadRequest("Malformed JSON body");
    error.requestId = requestId;
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(requestId ? { requestId } : {}),
      },
    });
    return;
  }

  if (err instanceof AppError) {
    err.requestId = requestId;
    const body = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
        ...(err.currentVersion !== undefined ? { currentVersion: err.currentVersion } : {}),
        ...(requestId ? { requestId } : {}),
      },
    };
    res.status(err.status).json(body);
    return;
  }

  // DEBUG: log unknown errors so the middleware self-failure is visible.
  logger.error({ err, requestId }, "unhandled error (non-AppError path)");

  // Unhandled error — 500, no internals in the body, full log server-side.
  const error = new InternalError();
  error.requestId = requestId;
  logger.error({ err, requestId }, "unhandled error");
  res.status(error.status).json({
    error: {
      code: error.code,
      message: error.message,
      ...(requestId ? { requestId } : {}),
    },
  });
};
