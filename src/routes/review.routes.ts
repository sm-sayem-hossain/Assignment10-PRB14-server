import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, ProductReview } from "../types";
import { AppError } from "../utils/AppError";
import { generateId, stripMongoId } from "../utils/helpers";

const router = Router();

const createReviewSchema = z.object({
  productId: z.string().trim().min(1, "Product ID is required"),
  rating: z.coerce.number().int().min(1, "Rating must be 1 to 5").max(5, "Rating must be 1 to 5"),
  comment: z.string().trim().min(3, "Please write a brief review comment").max(1000),
});

router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { reviews } = await getCollections();
    const filter: Record<string, unknown> = {};

    if (typeof req.query.productId === "string" && req.query.productId.trim()) {
      filter.productId = req.query.productId.trim();
    }

    const list = await reviews
      .find(filter, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      reviews: list.map(stripMongoId),
    });
  })
);

router.get(
  "/:productId",
  asyncHandler(async (req: Request, res: Response) => {
    const { productId } = req.params;
    const { reviews } = await getCollections();

    const list = await reviews
      .find({ productId }, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      reviews: list.map(stripMongoId),
    });
  })
);

router.post(
  "/",
  authenticate,
  validateBody(createReviewSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { productId, rating, comment } = req.body as z.infer<typeof createReviewSchema>;
    const userId = req.user!.id;

    const { products, orders, reviews, users } = await getCollections();

    const [product, user, purchasedOrder, existingReview] = await Promise.all([
      products.findOne({ id: productId }),
      users.findOne({ id: userId }),
      orders.findOne({
        customerId: userId,
        orderStatus: { $ne: "Cancel" },
        "items.productId": productId,
      }),
      reviews.findOne({ productId, userId }),
    ]);

    if (!product) {
      throw new AppError("Product not found", 404);
    }

    if (!purchasedOrder) {
      throw new AppError(
        "Only customers who have purchased this product can submit a review",
        403
      );
    }

    if (existingReview) {
      throw new AppError("You have already reviewed this product", 409);
    }

    const newReview: ProductReview = {
      id: generateId("rev"),
      productId,
      userId,
      userName: user?.name || req.user!.name,
      userAvatar:
        user?.photoUrl ||
        "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=200&auto=format&fit=crop&q=80",
      rating,
      comment,
      createdAt: new Date().toISOString(),
      verifiedPurchase: true,
    };

    await reviews.insertOne(newReview);

    const ratingAgg = await reviews
      .aggregate<{ avgRating: number; totalReviews: number }>([
        { $match: { productId } },
        {
          $group: {
            _id: "$productId",
            avgRating: { $avg: "$rating" },
            totalReviews: { $sum: 1 },
          },
        },
      ])
      .toArray();

    if (ratingAgg[0]) {
      await products.updateOne(
        { id: productId },
        {
          $set: {
            rating: Number(ratingAgg[0].avgRating.toFixed(1)),
            reviewsCount: ratingAgg[0].totalReviews,
          },
        }
      );
    }

    res.status(201).json({
      success: true,
      message: "Review submitted successfully",
      review: stripMongoId(newReview),
    });
  })
);

export default router;
