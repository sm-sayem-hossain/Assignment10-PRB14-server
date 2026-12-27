import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "../utils/AppError";
import { env } from "../config/env";

export function asyncHandler<Req extends Request = Request>(
  fn: (req: Req, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as Req, res, next)).catch(next);
  };
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function globalErrorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      message: err.message,
      ...(err.details ? { errors: err.details } : {}),
    });
    return;
  }

  const errorObj = err as { statusCode?: number; message?: string; code?: number };
  if (errorObj?.code === 11000) {
    res.status(409).json({
      success: false,
      message: "A record with this unique value already exists",
    });
    return;
  }

  const statusCode = errorObj?.statusCode && errorObj.statusCode >= 400 ? errorObj.statusCode : 500;
  const message =
    statusCode === 500 && env.nodeEnv === "production"
      ? "Internal server error"
      : errorObj?.message || "Internal server error";

  if (statusCode >= 500) {
    console.error("Unhandled server error:", err);
  }

  res.status(statusCode).json({
    success: false,
    message,
  });
}
