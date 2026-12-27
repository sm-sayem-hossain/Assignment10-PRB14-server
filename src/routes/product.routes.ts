import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, GroceryCategory, GroceryProduct } from "../types";
import { AppError } from "../utils/AppError";
import { generateId, stripMongoId } from "../utils/helpers";

const productRouter = Router();
const managerProductRouter = Router();

const CATEGORIES: [GroceryCategory, ...GroceryCategory[]] = [
  "Fresh Produce",
  "Dairy & Eggs",
  "Bakery & Grains",
  "Meat & Seafood",
  "Pantry Essentials",
  "Beverages",
  "Artisan Snacks",
];

const createProductSchema = z.object({
  name: z.string().trim().min(2, "Product name is required"),
  category: z.enum(CATEGORIES),
  description: z.string().trim().min(5, "Description must be at least 5 characters"),
  image: z.string().trim().url("Please provide a valid product image URL"),
  unit: z.string().trim().min(1, "Unit is required"),
  price: z.coerce.number().positive("Price must be greater than 0"),
  discountPrice: z.preprocess(
    (val) => (val === "" || val === null || val === undefined ? undefined : Number(val)),
    z.number().nonnegative().optional()
  ),
  stock: z.coerce.number().int().min(0, "Stock cannot be negative"),
  origin: z.string().trim().optional().default("Local Partner Farm"),
  shelfLife: z.string().trim().optional().default("5 days refrigerated"),
  organic: z.boolean().optional().default(false),
  featured: z.boolean().optional().default(false),
  nutritionHighlight: z.string().trim().optional(),
});

const updateProductSchema = createProductSchema.partial();

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSortSpec(sortParam?: string): Record<string, 1 | -1> {
  switch (sortParam) {
    case "price-asc":
    case "price_asc":
      return { price: 1, createdAt: -1 };
    case "price-desc":
    case "price_desc":
      return { price: -1, createdAt: -1 };
    case "rating":
      return { rating: -1, reviewsCount: -1 };
    case "newest":
      return { createdAt: -1 };
    case "name-asc":
      return { name: 1 };
    default:
      return { featured: -1, createdAt: -1 };
  }
}

productRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { products } = await getCollections();
    const {
      search,
      category,
      storeId,
      organic,
      inStock,
      onOffer,
      featured,
      minPrice,
      maxPrice,
      sort,
      page: pageRaw,
      limit: limitRaw,
    } = req.query;

    const conditions: Record<string, unknown>[] = [];

    if (typeof search === "string" && search.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), "i");
      conditions.push({
        $or: [
          { name: regex },
          { category: regex },
          { description: regex },
          { storeName: regex },
          { origin: regex },
        ],
      });
    }

    if (typeof category === "string" && category.trim() && category !== "All") {
      conditions.push({ category: category.trim() });
    }

    if (typeof storeId === "string" && storeId.trim() && storeId !== "All") {
      conditions.push({ storeId: storeId.trim() });
    }

    if (organic === "true") {
      conditions.push({ organic: true });
    }

    if (featured === "true") {
      conditions.push({ featured: true });
    }

    if (inStock === "true") {
      conditions.push({ stock: { $gt: 0 } });
    }

    if (onOffer === "true") {
      conditions.push({
        discountPrice: { $exists: true, $gt: 0 },
        $expr: { $lt: ["$discountPrice", "$price"] },
      });
    }

    const parsedMin = minPrice !== undefined ? Number(minPrice) : NaN;
    const parsedMax = maxPrice !== undefined ? Number(maxPrice) : NaN;

    if (!Number.isNaN(parsedMin) || !Number.isNaN(parsedMax)) {
      const effectivePriceExpr = {
        $ifNull: ["$discountPrice", "$price"],
      };
      const priceChecks: Record<string, unknown>[] = [];
      if (!Number.isNaN(parsedMin)) {
        priceChecks.push({ $gte: [effectivePriceExpr, parsedMin] });
      }
      if (!Number.isNaN(parsedMax)) {
        priceChecks.push({ $lte: [effectivePriceExpr, parsedMax] });
      }
      conditions.push({ $expr: { $and: priceChecks } });
    }

    const filter = conditions.length > 0 ? { $and: conditions } : {};

    const page = Math.max(1, Number.parseInt(String(pageRaw || "1"), 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(limitRaw || "12"), 10) || 12));
    const skip = (page - 1) * limit;

    const sortSpec = buildSortSpec(typeof sort === "string" ? sort : undefined);

    const [items, total] = await Promise.all([
      products
        .find(filter, { projection: { _id: 0 } })
        .sort(sortSpec)
        .skip(skip)
        .limit(limit)
        .toArray(),
      products.countDocuments(filter),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));

    res.json({
      success: true,
      products: items.map(stripMongoId),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  })
);

productRouter.get(
  "/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { products, reviews, stores } = await getCollections();

    const product = await products.findOne({ id }, { projection: { _id: 0 } });
    if (!product) {
      throw new AppError("Product not found", 404);
    }

    const [productReviews, store] = await Promise.all([
      reviews
        .find({ productId: id }, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .toArray(),
      stores.findOne({ id: product.storeId }, { projection: { _id: 0 } }),
    ]);

    res.json({
      success: true,
      product: stripMongoId(product),
      store: store ? stripMongoId(store) : null,
      reviews: productReviews.map(stripMongoId),
    });
  })
);

productRouter.post(
  "/",
  authenticate,
  authorizeRoles("manager"),
  validateBody(createProductSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const storeId = req.user?.storeId;
    if (!storeId) {
      throw new AppError("No store is assigned to this manager account", 403);
    }

    const data = req.body as z.infer<typeof createProductSchema>;
    if (data.discountPrice !== undefined && data.discountPrice >= data.price) {
      throw new AppError("Discount price must be lower than regular price", 400);
    }

    const { stores, products } = await getCollections();
    const store = await stores.findOne({ id: storeId });
    if (!store) {
      throw new AppError("Assigned store not found", 404);
    }

    const newProduct: GroceryProduct = {
      id: generateId("gb"),
      name: data.name,
      category: data.category,
      description: data.description,
      image: data.image,
      storeId: store.id,
      storeName: store.name,
      unit: data.unit,
      price: data.price,
      ...(data.discountPrice && data.discountPrice > 0
        ? { discountPrice: data.discountPrice }
        : {}),
      stock: data.stock,
      rating: 4.8,
      reviewsCount: 0,
      origin: data.origin,
      shelfLife: data.shelfLife,
      organic: data.organic,
      featured: data.featured,
      ...(data.nutritionHighlight ? { nutritionHighlight: data.nutritionHighlight } : {}),
      createdAt: new Date().toISOString(),
    };

    await products.insertOne(newProduct);

    res.status(201).json({
      success: true,
      message: "Product added successfully",
      product: stripMongoId(newProduct),
    });
  })
);

productRouter.patch(
  "/:id",
  authenticate,
  authorizeRoles("manager"),
  validateBody(updateProductSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const managerStoreId = req.user?.storeId;
    if (!managerStoreId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { products } = await getCollections();
    const existing = await products.findOne({ id });
    if (!existing) {
      throw new AppError("Product not found", 404);
    }

    if (existing.storeId !== managerStoreId) {
      throw new AppError("You can only update products belonging to your assigned store", 403);
    }

    const updates = req.body as z.infer<typeof updateProductSchema>;
    const effectivePrice = updates.price ?? existing.price;

    if (
      updates.discountPrice !== undefined &&
      updates.discountPrice > 0 &&
      updates.discountPrice >= effectivePrice
    ) {
      throw new AppError("Discount price must be lower than regular price", 400);
    }

    const setPayload: Record<string, unknown> = {};
    const unsetPayload: Record<string, ""> = {};

    for (const [key, value] of Object.entries(updates)) {
      if (key === "discountPrice") {
        if (value === undefined || value === 0) {
          unsetPayload.discountPrice = "";
        } else {
          setPayload.discountPrice = value;
        }
      } else if (value !== undefined) {
        setPayload[key] = value;
      }
    }

    const updateOps: Record<string, unknown> = {};
    if (Object.keys(setPayload).length > 0) updateOps.$set = setPayload;
    if (Object.keys(unsetPayload).length > 0) updateOps.$unset = unsetPayload;

    if (Object.keys(updateOps).length > 0) {
      await products.updateOne({ id }, updateOps);
    }

    const updated = await products.findOne({ id }, { projection: { _id: 0 } });

    res.json({
      success: true,
      message: "Product updated successfully",
      product: stripMongoId(updated!),
    });
  })
);

productRouter.delete(
  "/:id",
  authenticate,
  authorizeRoles("manager"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const managerStoreId = req.user?.storeId;
    if (!managerStoreId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { products } = await getCollections();
    const existing = await products.findOne({ id });
    if (!existing) {
      throw new AppError("Product not found", 404);
    }

    if (existing.storeId !== managerStoreId) {
      throw new AppError("You can only delete products belonging to your assigned store", 403);
    }

    await products.deleteOne({ id });

    res.json({
      success: true,
      message: "Product deleted successfully",
      deletedId: id,
    });
  })
);

managerProductRouter.get(
  "/",
  authenticate,
  authorizeRoles("manager"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const storeId = req.user?.storeId;
    if (!storeId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { products } = await getCollections();
    const filter: Record<string, unknown> = { storeId };

    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const regex = new RegExp(escapeRegex(req.query.search.trim()), "i");
      filter.$or = [{ name: regex }, { category: regex }];
    }

    if (typeof req.query.category === "string" && req.query.category !== "All") {
      filter.category = req.query.category;
    }

    const list = await products
      .find(filter, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      products: list.map(stripMongoId),
      total: list.length,
    });
  })
);

export { productRouter, managerProductRouter };
