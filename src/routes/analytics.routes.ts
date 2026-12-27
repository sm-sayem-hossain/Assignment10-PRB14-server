import { Router, type Response } from "express";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import type { AuthenticatedRequest } from "../types";
import { AppError } from "../utils/AppError";
import { stripMongoId } from "../utils/helpers";

const router = Router();

router.get(
  "/admin",
  authenticate,
  authorizeRoles("admin"),
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const { users, stores, products, orders, transactions } = await getCollections();

    const [
      userRoleAgg,
      storeStatsAgg,
      productCategoryAgg,
      orderStatusAgg,
      paidTxAgg,
      revenueByStoreAgg,
    ] = await Promise.all([
      users
        .aggregate<{ _id: string; count: number }>([
          { $group: { _id: "$role", count: { $sum: 1 } } },
        ])
        .toArray(),
      stores
        .aggregate<{ _id: boolean; count: number }>([
          { $group: { _id: "$isActive", count: { $sum: 1 } } },
        ])
        .toArray(),
      products
        .aggregate<{ category: string; count: number; totalStock: number }>([
          {
            $group: {
              _id: "$category",
              count: { $sum: 1 },
              totalStock: { $sum: "$stock" },
            },
          },
          { $project: { _id: 0, category: "$_id", count: 1, totalStock: 1 } },
          { $sort: { count: -1 } },
        ])
        .toArray(),
      orders
        .aggregate<{ status: string; count: number; amount: number }>([
          {
            $group: {
              _id: "$orderStatus",
              count: { $sum: 1 },
              amount: { $sum: "$totalAmount" },
            },
          },
          { $project: { _id: 0, status: "$_id", count: 1, amount: 1 } },
          { $sort: { count: -1 } },
        ])
        .toArray(),
      transactions
        .aggregate<{ _id: null; totalRevenue: number; paidCount: number }>([
          { $match: { paymentStatus: "Paid" } },
          {
            $group: {
              _id: null,
              totalRevenue: { $sum: "$amount" },
              paidCount: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      transactions
        .aggregate<{ storeName: string; revenue: number; transactionsCount: number }>([
          { $match: { paymentStatus: "Paid" } },
          {
            $group: {
              _id: "$storeName",
              revenue: { $sum: "$amount" },
              transactionsCount: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              storeName: "$_id",
              revenue: 1,
              transactionsCount: 1,
            },
          },
          { $sort: { revenue: -1 } },
        ])
        .toArray(),
    ]);

    const roleCountMap = new Map(userRoleAgg.map((r) => [r._id, r.count]));
    const totalCustomers = roleCountMap.get("customer") ?? 0;
    const totalManagers = roleCountMap.get("manager") ?? 0;

    const totalStores = storeStatsAgg.reduce((sum, s) => sum + s.count, 0);
    const activeStores = storeStatsAgg.find((s) => s._id === true)?.count ?? 0;
    const totalProducts = productCategoryAgg.reduce((sum, p) => sum + p.count, 0);

    const statusCountMap = new Map(orderStatusAgg.map((o) => [o.status, o.count]));
    const totalOrders = orderStatusAgg.reduce((sum, o) => sum + o.count, 0);
    const pendingOrders = statusCountMap.get("Pending") ?? 0;
    const deliveredOrders = statusCountMap.get("Delivered") ?? 0;

    const totalRevenue = paidTxAgg[0]?.totalRevenue ?? 0;

    res.json({
      success: true,
      stats: {
        totalCustomers,
        totalStoreManagers: totalManagers,
        totalStores,
        activeStores,
        totalProducts,
        totalOrders,
        pendingOrders,
        deliveredOrders,
        totalRevenue,
      },
      charts: {
        ordersByStatus: orderStatusAgg,
        productsByCategory: productCategoryAgg,
        revenueByStore: revenueByStoreAgg,
      },
    });
  })
);

router.get(
  "/manager",
  authenticate,
  authorizeRoles("manager"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const storeId = req.user?.storeId;
    if (!storeId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { products, orders } = await getCollections();

    const [productSummaryAgg, productCategoryAgg, orderSummaryAgg, orderStatusAgg] =
      await Promise.all([
        products
          .aggregate<{
            _id: null;
            totalProducts: number;
            availableProducts: number;
            lowStockProducts: number;
            outOfStockProducts: number;
          }>([
            { $match: { storeId } },
            {
              $group: {
                _id: null,
                totalProducts: { $sum: 1 },
                availableProducts: {
                  $sum: { $cond: [{ $gt: ["$stock", 0] }, 1, 0] },
                },
                lowStockProducts: {
                  $sum: {
                    $cond: [
                      { $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", 10] }] },
                      1,
                      0,
                    ],
                  },
                },
                outOfStockProducts: {
                  $sum: { $cond: [{ $eq: ["$stock", 0] }, 1, 0] },
                },
              },
            },
          ])
          .toArray(),
        products
          .aggregate<{ category: string; count: number; totalStock: number }>([
            { $match: { storeId } },
            {
              $group: {
                _id: "$category",
                count: { $sum: 1 },
                totalStock: { $sum: "$stock" },
              },
            },
            { $project: { _id: 0, category: "$_id", count: 1, totalStock: 1 } },
            { $sort: { count: -1 } },
          ])
          .toArray(),
        orders
          .aggregate<{
            _id: null;
            totalOrders: number;
            pendingOrders: number;
            completedOrders: number;
            totalSales: number;
          }>([
            { $match: { storeId } },
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                pendingOrders: {
                  $sum: {
                    $cond: [{ $eq: ["$orderStatus", "Pending"] }, 1, 0],
                  },
                },
                completedOrders: {
                  $sum: {
                    $cond: [{ $eq: ["$orderStatus", "Delivered"] }, 1, 0],
                  },
                },
                totalSales: {
                  $sum: {
                    $cond: [
                      { $ne: ["$orderStatus", "Cancel"] },
                      "$totalAmount",
                      0,
                    ],
                  },
                },
              },
            },
          ])
          .toArray(),
        orders
          .aggregate<{ status: string; count: number; revenue: number }>([
            { $match: { storeId } },
            {
              $group: {
                _id: "$orderStatus",
                count: { $sum: 1 },
                revenue: { $sum: "$totalAmount" },
              },
            },
            { $project: { _id: 0, status: "$_id", count: 1, revenue: 1 } },
            { $sort: { count: -1 } },
          ])
          .toArray(),
      ]);

    const prodStats = productSummaryAgg[0] ?? {
      totalProducts: 0,
      availableProducts: 0,
      lowStockProducts: 0,
      outOfStockProducts: 0,
    };

    const ordStats = orderSummaryAgg[0] ?? {
      totalOrders: 0,
      pendingOrders: 0,
      completedOrders: 0,
      totalSales: 0,
    };

    res.json({
      success: true,
      storeId,
      stats: {
        totalProducts: prodStats.totalProducts,
        availableProducts: prodStats.availableProducts,
        lowStockProducts: prodStats.lowStockProducts,
        outOfStockProducts: prodStats.outOfStockProducts,
        totalOrders: ordStats.totalOrders,
        pendingOrders: ordStats.pendingOrders,
        completedOrders: ordStats.completedOrders,
        totalSales: ordStats.totalSales,
      },
      charts: {
        ordersByStatus: orderStatusAgg,
        productsByCategory: productCategoryAgg,
      },
    });
  })
);

router.get(
  "/customer",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const customerId = req.user!.id;
    const { orders } = await getCollections();

    const [summaryAgg, recentOrders, statusBreakdown] = await Promise.all([
      orders
        .aggregate<{
          _id: null;
          totalOrders: number;
          pendingOrders: number;
          completedOrders: number;
          cancelledOrders: number;
          totalSpent: number;
        }>([
          { $match: { customerId } },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              pendingOrders: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        "$orderStatus",
                        [
                          "Pending",
                          "Confirm",
                          "Processing",
                          "Ready for Delivery",
                          "Out for Delivery",
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              completedOrders: {
                $sum: { $cond: [{ $eq: ["$orderStatus", "Delivered"] }, 1, 0] },
              },
              cancelledOrders: {
                $sum: { $cond: [{ $eq: ["$orderStatus", "Cancel"] }, 1, 0] },
              },
              totalSpent: {
                $sum: {
                  $cond: [{ $ne: ["$orderStatus", "Cancel"] }, "$totalAmount", 0],
                },
              },
            },
          },
        ])
        .toArray(),
      orders
        .find({ customerId }, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
      orders
        .aggregate<{ status: string; count: number }>([
          { $match: { customerId } },
          { $group: { _id: "$orderStatus", count: { $sum: 1 } } },
          { $project: { _id: 0, status: "$_id", count: 1 } },
          { $sort: { count: -1 } },
        ])
        .toArray(),
    ]);

    const stats = summaryAgg[0] ?? {
      totalOrders: 0,
      pendingOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      totalSpent: 0,
    };

    res.json({
      success: true,
      stats: {
        totalOrders: stats.totalOrders,
        pendingOrders: stats.pendingOrders,
        completedOrders: stats.completedOrders,
        cancelledOrders: stats.cancelledOrders,
        totalSpent: stats.totalSpent,
      },
      recentOrders: recentOrders.map(stripMongoId),
      charts: {
        ordersByStatus: statusBreakdown,
      },
    });
  })
);

export default router;
