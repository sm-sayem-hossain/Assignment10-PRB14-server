import { Router, type Request, type Response } from "express";
import { getCollections } from "../config/db";
import { asyncHandler } from "../middleware/errorHandler";
import { AppError } from "../utils/AppError";
import { stripMongoId } from "../utils/helpers";

const router = Router();

router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { stores } = await getCollections();
    const filter: Record<string, unknown> = {};

    if (req.query.activeOnly === "true") {
      filter.isActive = true;
    }

    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim(), "i");
      filter.$or = [{ name: regex }, { tagline: regex }, { location: regex }];
    }

    const list = await stores.find(filter, { projection: { _id: 0 } }).sort({ rating: -1 }).toArray();

    res.json({
      success: true,
      stores: list.map(stripMongoId),
      total: list.length,
    });
  })
);

router.get(
  "/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { stores } = await getCollections();
    const store = await stores.findOne(
      { $or: [{ id }, { slug: id }] },
      { projection: { _id: 0 } }
    );

    if (!store) {
      throw new AppError("Store not found", 404);
    }

    res.json({
      success: true,
      store: stripMongoId(store),
    });
  })
);

export default router;
