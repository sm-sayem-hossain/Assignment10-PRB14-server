import type { Coupon } from "../types";
import { AppError } from "./AppError";

export const INSIDE_DHAKA_DELIVERY_CHARGE = 60;
export const OUTSIDE_DHAKA_DELIVERY_CHARGE = 120;

export function getDeliveryZone(district?: string): "inside_dhaka" | "outside_dhaka" {
  return (district || "").trim().toLowerCase() === "dhaka"
    ? "inside_dhaka"
    : "outside_dhaka";
}

export function calculateDeliveryCharge(subtotal: number, district?: string): number {
  if (subtotal <= 0) return 0;
  return getDeliveryZone(district) === "inside_dhaka"
    ? INSIDE_DHAKA_DELIVERY_CHARGE
    : OUTSIDE_DHAKA_DELIVERY_CHARGE;
}

export function validateAndComputeCouponDiscount(
  coupon: Coupon | null,
  subtotal: number
): number {
  if (!coupon) {
    throw new AppError("Coupon code not found", 404);
  }

  if (!coupon.isActive) {
    throw new AppError("This coupon is currently inactive", 400);
  }

  const expiryDate = new Date(coupon.expiresAt);
  // Set end-of-day UTC for YYYY-MM-DD date strings so expiry day remains valid
  if (/^\d{4}-\d{2}-\d{2}$/.test(coupon.expiresAt)) {
    expiryDate.setUTCHours(23, 59, 59, 999);
  }

  if (Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() < Date.now()) {
    throw new AppError("This coupon has expired", 400);
  }

  if (coupon.usedCount >= coupon.usageLimit) {
    throw new AppError("This coupon has reached its usage limit", 400);
  }

  if (subtotal < coupon.minOrderAmount) {
    throw new AppError(
      `Minimum order amount of ${coupon.minOrderAmount} is required for coupon ${coupon.code}`,
      400
    );
  }

  const rawDiscount =
    coupon.discountType === "percent"
      ? Math.round((subtotal * coupon.value) / 100)
      : coupon.value;

  return Math.min(subtotal, Math.max(0, rawDiscount));
}
