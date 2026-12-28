import type { NextFunction, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { getCollections } from "../config/db";
import type { AuthenticatedRequest, JwtUserPayload, UserRole } from "../types";
import { AppError } from "../utils/AppError";

export function signAuthToken(payload: JwtUserPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: "7d" });
}

export async function authenticate(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError("Authentication token is required", 401);
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError("Authentication token is missing", 401);
    }

    let decoded: JwtUserPayload;
    try {
      decoded = jwt.verify(token, env.jwtSecret) as JwtUserPayload;
    } catch {
      throw new AppError("Invalid or expired authentication token", 401);
    }

    const { users } = await getCollections();
    const user = await users.findOne({ id: decoded.id });

    if (!user) {
      throw new AppError("Account no longer exists", 401);
    }

    if (!user.isActive) {
      throw new AppError("Your account has been deactivated. Contact support or an administrator.", 403);
    }

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      storeId: user.storeId,
      storeName: user.storeName,
    };

    next();
  } catch (error) {
    next(error);
  }
}

export function authorizeRoles(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError("Authentication required", 401));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError("You do not have permission to perform this action", 403));
      return;
    }

    next();
  };
}

export async function optionalAuthenticate(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      next();
      return;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      next();
      return;
    }

    const decoded = jwt.verify(token, env.jwtSecret) as JwtUserPayload;
    const { users } = await getCollections();
    const user = await users.findOne({ id: decoded.id });

    if (user && user.isActive) {
      req.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        storeId: user.storeId,
        storeName: user.storeName,
      };
    }
  } catch {
    // Treat invalid/expired token as guest for public-capable endpoints
  }
  next();
}
