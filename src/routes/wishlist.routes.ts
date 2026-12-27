import { Router, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, WishlistItem } from "../types";
import { AppError } from "../utils/AppError";
import { generateId, stripMongoId } from "../utils/helpers";

const router = Router();

const toggleWishlistSchema = z.object({
  productId: z.string().trim().min(1, "Product ID is required"),
});

async function getUserWishlistData(userId: string) {
  const { wishlists, products } = await getCollections();
  const entries = await wishlists
    .find({ userId }, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();

  const productIds = entries.map((e) => e.productId);
  const items =
    productIds.length > 0
      ? await products
          .find({ id: { $in: productIds } }, { projection: { _id: 0 } })
          .toArray()
      : [];

  return {
    productIds,
    products: items.map(stripMongoId),
  };
}

router.get(
  "/",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const data = await getUserWishlistData(req.user!.id);

    res.json({
      success: true,
      ...data,
    });
  })
);

router.post(
  "/toggle",
  authenticate,
  validateBody(toggleWishlistSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { productId } = req.body as z.infer<typeof toggleWishlistSchema>;
    const userId = req.user!.id;

    const { wishlists, products } = await getCollections();
    const product = await products.findOne({ id: productId });
    if (!product) {
      throw new AppError("Product not found", 404);
    }

    const existing = await wishlists.findOne({ userId, productId });
    let wishlisted: boolean;

    if (existing) {
      await wishlists.deleteOne({ userId, productId });
      wishlisted = false;
    } else {
      const entry: WishlistItem = {
        id: generateId("wish"),
        userId,
        productId,
        createdAt: new Date().toISOString(),
      };
      await wishlists.insertOne(entry);
      wishlisted = true;
    }

    const data = await getUserWishlistData(userId);

    res.json({
      success: true,
      wishlisted,
      message: wishlisted ? "Added to wishlist" : "Removed from wishlist",
      ...data,
    });
  })
);

router.delete(
  "/:productId",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { productId } = req.params;
    const userId = req.user!.id;

    const { wishlists } = await getCollections();
    await wishlists.deleteOne({ userId, productId });
    const data = await getUserWishlistData(userId);

    res.json({
      success: true,
      message: "Removed from wishlist",
      ...data,
    });
  })
);

export default router;
