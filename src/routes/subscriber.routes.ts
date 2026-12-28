import crypto from "crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import { AppError } from "../utils/AppError";
import { stripMongoId } from "../utils/helpers";

const subscribeSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address").max(180),
});

export const subscriberRouter = Router();

subscriberRouter.post(
  "/",
  validateBody(subscribeSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const email = (req.body.email as string).toLowerCase().trim();
    const { subscribers } = await getCollections();

    const existing = await subscribers.findOne({ email }, { projection: { _id: 0 } });
    if (existing) {
      res.status(200).json({
        success: true,
        alreadySubscribed: true,
        message: "This email is already subscribed to Harvest Dispatch.",
        subscriber: stripMongoId(existing),
      });
      return;
    }

    const doc = {
      id: `sub-${crypto.randomUUID()}`,
      email,
      source: "footer" as const,
      subscribedAt: new Date().toISOString(),
    };

    await subscribers.insertOne(doc);

    res.status(201).json({
      success: true,
      alreadySubscribed: false,
      message: "Subscribed to Harvest Dispatch!",
      subscriber: stripMongoId(doc),
    });
  })
);

export const adminSubscriberRouter = Router();
adminSubscriberRouter.use(authenticate, authorizeRoles("admin"));

adminSubscriberRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { subscribers } = await getCollections();
    const filter: Record<string, unknown> = {};

    const { search } = req.query;
    if (typeof search === "string" && search.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.email = new RegExp(escaped, "i");
    }

    const list = await subscribers
      .find(filter, { projection: { _id: 0 } })
      .sort({ subscribedAt: -1 })
      .toArray();

    res.json({
      success: true,
      subscribers: list.map(stripMongoId),
      total: list.length,
    });
  })
);

adminSubscriberRouter.delete(
  "/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { subscribers } = await getCollections();

    const result = await subscribers.deleteOne({ id });
    if (result.deletedCount === 0) {
      throw new AppError("Subscriber not found", 404);
    }

    res.json({
      success: true,
      message: "Subscriber removed",
    });
  })
);
