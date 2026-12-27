import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import { AppError } from "../utils/AppError";
import { sanitizeUser, stripMongoId } from "../utils/helpers";
import {
  AVAILABLE_AI_MODELS,
  getAiManagerStatus,
  getConfiguredProviders,
  getOrInitAiConfig,
  testAiProvider,
} from "./ai.routes";

const router = Router();

router.use(authenticate, authorizeRoles("admin"));

router.get(
  "/managers",
  asyncHandler(async (_req: Request, res: Response) => {
    const { users, stores } = await getCollections();
    const [managers, storeList] = await Promise.all([
      users.find({ role: "manager" }).sort({ createdAt: -1 }).toArray(),
      stores.find({}, { projection: { _id: 0 } }).toArray(),
    ]);

    const storeMap = new Map(storeList.map((s) => [s.id, stripMongoId(s)]));

    const enriched = managers.map((mgr) => ({
      ...sanitizeUser(mgr),
      store: mgr.storeId ? storeMap.get(mgr.storeId) ?? null : null,
    }));

    res.json({
      success: true,
      managers: enriched,
      total: enriched.length,
    });
  })
);

router.patch(
  "/managers/:id/toggle",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { users, stores } = await getCollections();

    const manager = await users.findOne({ id, role: "manager" });
    if (!manager) {
      throw new AppError("Store manager not found", 404);
    }

    const nextActive = !manager.isActive;

    await users.updateOne({ id: manager.id }, { $set: { isActive: nextActive } });

    if (manager.storeId) {
      await stores.updateOne({ id: manager.storeId }, { $set: { isActive: nextActive } });
    } else {
      await stores.updateOne({ managerId: manager.id }, { $set: { isActive: nextActive } });
    }

    const [updatedManager, updatedStore] = await Promise.all([
      users.findOne({ id: manager.id }),
      manager.storeId
        ? stores.findOne({ id: manager.storeId }, { projection: { _id: 0 } })
        : stores.findOne({ managerId: manager.id }, { projection: { _id: 0 } }),
    ]);

    res.json({
      success: true,
      message: `Store manager ${manager.name} ${nextActive ? "activated" : "deactivated"}`,
      manager: sanitizeUser(updatedManager!),
      store: updatedStore ? stripMongoId(updatedStore) : null,
    });
  })
);

router.get(
  "/transactions",
  asyncHandler(async (req: Request, res: Response) => {
    const { transactions } = await getCollections();
    const filter: Record<string, unknown> = {};

    const { paymentStatus, search } = req.query;
    if (
      typeof paymentStatus === "string" &&
      paymentStatus.trim() &&
      paymentStatus !== "All"
    ) {
      filter.paymentStatus = paymentStatus.trim();
    }

    if (typeof search === "string" && search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { transactionId: regex },
        { orderNumber: regex },
        { customerName: regex },
        { customerEmail: regex },
        { storeName: regex },
      ];
    }

    const list = await transactions
      .find(filter, { projection: { _id: 0 } })
      .sort({ timestamp: -1 })
      .toArray();

    res.json({
      success: true,
      transactions: list.map(stripMongoId),
      total: list.length,
    });
  })
);

const aiConfigPatchSchema = z.object({
  activeProviderId: z.string().trim().min(1).optional(),
  activeModel: z.string().trim().min(1).optional(),
  autoFailover: z.boolean().optional(),
});

router.get(
  "/ai/status",
  asyncHandler(async (_req: Request, res: Response) => {
    const status = await getAiManagerStatus();
    res.json({ success: true, ...status });
  })
);

router.patch(
  "/ai/config",
  validateBody(aiConfigPatchSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof aiConfigPatchSchema>;
    const current = await getOrInitAiConfig();
    const configured = getConfiguredProviders();

    if (
      body.activeProviderId &&
      !configured.some((p) => p.id === body.activeProviderId)
    ) {
      throw new AppError("Selected AI provider key is not configured", 400);
    }

    if (
      body.activeModel &&
      !AVAILABLE_AI_MODELS.some((m) => m.id === body.activeModel)
    ) {
      throw new AppError("Selected AI model is not supported", 400);
    }

    const { aiConfig } = await getCollections();
    const updated = {
      id: "default" as const,
      activeProviderId: body.activeProviderId ?? current.activeProviderId,
      activeModel: body.activeModel ?? current.activeModel,
      autoFailover: body.autoFailover ?? current.autoFailover,
      updatedAt: new Date().toISOString(),
    };

    await aiConfig.updateOne({ id: "default" }, { $set: updated }, { upsert: true });
    const status = await getAiManagerStatus();
    res.json({ success: true, message: "AI provider settings updated", ...status });
  })
);

router.post(
  "/ai/test",
  asyncHandler(async (req: Request, res: Response) => {
    const providerId =
      typeof req.body?.providerId === "string" ? req.body.providerId : undefined;
    const result = await testAiProvider(providerId);
    res.status(result.ok ? 200 : 502).json({ success: result.ok, ...result });
  })
);

router.post(
  "/ai/reset-stats",
  asyncHandler(async (_req: Request, res: Response) => {
    const { aiUsage } = await getCollections();
    await aiUsage.deleteMany({});
    const status = await getAiManagerStatus();
    res.json({ success: true, message: "AI usage stats cleared", ...status });
  })
);

export default router;
