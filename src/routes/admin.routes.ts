import { Router, type Request, type Response } from "express";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { AppError } from "../utils/AppError";
import { sanitizeUser, stripMongoId } from "../utils/helpers";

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

export default router;
