import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { Coupon } from "../types";
import { AppError } from "../utils/AppError";
import { generateId, stripMongoId } from "../utils/helpers";
import { validateAndComputeCouponDiscount } from "../utils/pricing";

const router = Router();

const createCouponSchema = z.object({
  code: z.string().trim().min(3, "Coupon code must be at least 3 characters").max(24),
  discountType: z.enum(["percent", "flat"]),
  value: z.coerce.number().positive("Discount value must be positive"),
  minOrderAmount: z.coerce.number().min(0).default(0),
  expiresAt: z.string().trim().min(4, "Expiration date is required"),
  usageLimit: z.coerce.number().int().positive("Usage limit must be at least 1").default(100),
});

const validateCouponSchema = z.object({
  code: z.string().trim().min(1, "Coupon code is required"),
  subtotal: z.coerce.number().min(0, "Subtotal must be non-negative"),
});

router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { coupons } = await getCollections();
    const filter: Record<string, unknown> = {};

    if (req.query.activeOnly === "true") {
      filter.isActive = true;
    }

    const list = await coupons
      .find(filter, { projection: { _id: 0 } })
      .sort({ expiresAt: 1 })
      .toArray();

    res.json({
      success: true,
      coupons: list.map(stripMongoId),
    });
  })
);

router.post(
  "/",
  authenticate,
  authorizeRoles("admin"),
  validateBody(createCouponSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const data = req.body as z.infer<typeof createCouponSchema>;
    const normalizedCode = data.code.toUpperCase();

    if (data.discountType === "percent" && data.value > 90) {
      throw new AppError("Percentage discount cannot exceed 90%", 400);
    }

    const { coupons } = await getCollections();
    const existing = await coupons.findOne({ code: normalizedCode });
    if (existing) {
      throw new AppError(`Coupon code ${normalizedCode} already exists`, 409);
    }

    const coupon: Coupon = {
      id: generateId("cpn"),
      code: normalizedCode,
      discountType: data.discountType,
      value: data.value,
      minOrderAmount: data.minOrderAmount,
      expiresAt: data.expiresAt,
      usageLimit: data.usageLimit,
      usedCount: 0,
      isActive: true,
    };

    await coupons.insertOne(coupon);

    res.status(201).json({
      success: true,
      message: "Coupon created successfully",
      coupon: stripMongoId(coupon),
    });
  })
);

router.patch(
  "/:id/toggle",
  authenticate,
  authorizeRoles("admin"),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { coupons } = await getCollections();

    const existing = await coupons.findOne({ id });
    if (!existing) {
      throw new AppError("Coupon not found", 404);
    }

    const nextActive = !existing.isActive;
    await coupons.updateOne({ id }, { $set: { isActive: nextActive } });

    res.json({
      success: true,
      message: `Coupon ${existing.code} ${nextActive ? "activated" : "deactivated"}`,
      coupon: stripMongoId({ ...existing, isActive: nextActive }),
    });
  })
);

router.post(
  "/validate",
  validateBody(validateCouponSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { code, subtotal } = req.body as z.infer<typeof validateCouponSchema>;
    const normalizedCode = code.toUpperCase();

    const { coupons } = await getCollections();
    const coupon = await coupons.findOne({ code: normalizedCode }, { projection: { _id: 0 } });
    const discount = validateAndComputeCouponDiscount(coupon, subtotal);

    res.json({
      success: true,
      valid: true,
      code: coupon!.code,
      discount,
      coupon: stripMongoId(coupon!),
    });
  })
);

export default router;
