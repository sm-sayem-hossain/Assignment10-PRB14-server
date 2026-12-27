import crypto from "crypto";
import type { User, UserDocument } from "../types";

export function generateId(prefix: string): string {
  const random = crypto.randomBytes(4).toString("hex");
  return `${prefix}-${random}`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function sanitizeUser(doc: UserDocument): User {
  const { passwordHash: _passwordHash, authProvider: _authProvider, ...rest } = doc;
  const clean = { ...rest } as User & { _id?: unknown };
  delete clean._id;
  return clean;
}

export function stripMongoId<T extends object>(doc: T): T {
  const copy = { ...doc } as T & { _id?: unknown };
  delete copy._id;
  return copy;
}
