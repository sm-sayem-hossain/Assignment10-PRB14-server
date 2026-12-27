import { Router, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, authorizeRoles } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type {
  AuthenticatedRequest,
  Order,
  OrderItem,
  OrderStatus,
  PaymentMethod,
  Transaction,
} from "../types";
import { AppError } from "../utils/AppError";
import { generateId, stripMongoId } from "../utils/helpers";
import {
  calculateDeliveryCharge,
  getDeliveryZone,
  validateAndComputeCouponDiscount,
} from "../utils/pricing";

const orderRouter = Router();
const managerOrderRouter = Router();

const ORDER_STATUSES: [OrderStatus, ...OrderStatus[]] = [
  "Pending",
  "Confirm",
  "Processing",
  "Ready for Delivery",
  "Out for Delivery",
  "Delivered",
  "Cancel",
];

const PAYMENT_METHODS: [PaymentMethod, ...PaymentMethod[]] = [
  "SSLCommerz",
  "Stripe",
  "Cash on Delivery",
];

const createOrderSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        quantity: z.coerce.number().int().positive("Quantity must be at least 1"),
      })
    )
    .min(1, "Order must contain at least one item"),
  deliveryInfo: z.object({
    customerName: z.string().trim().min(2, "Customer name is required"),
    contactNumber: z.string().trim().min(6, "Valid contact number is required"),
    deliveryAddress: z.string().trim().min(5, "Delivery address is required"),
    division: z.string().trim().optional(),
    district: z.string().trim().optional(),
    thana: z.string().trim().optional(),
    streetAddress: z.string().trim().optional(),
    deliveryZone: z.enum(["inside_dhaka", "outside_dhaka"]).optional(),
    deliverySlot: z.string().trim().optional(),
    note: z.string().trim().optional(),
  }),
  paymentMethod: z.enum(PAYMENT_METHODS).default("Cash on Delivery"),
  couponCode: z.string().trim().optional(),
});

const updateStatusSchema = z.object({
  orderStatus: z.enum(ORDER_STATUSES),
});

function generateOrderNumber(): string {
  const now = new Date();
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `GB-${yy}${mm}-${rand}`;
}

function generateTransactionId(method: PaymentMethod): string {
  const prefix =
    method === "SSLCommerz" ? "SSL" : method === "Stripe" ? "STRP" : "COD";
  const token = Math.random().toString(36).substring(2, 10).toUpperCase();
  return `${prefix}-${token}`;
}

orderRouter.post(
  "/",
  authenticate,
  validateBody(createOrderSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { items, deliveryInfo, paymentMethod, couponCode } = req.body as z.infer<
      typeof createOrderSchema
    >;

    const { products, orders, transactions, coupons, users } = await getCollections();
    const customer = await users.findOne({ id: req.user!.id });
    if (!customer) {
      throw new AppError("Customer account not found", 404);
    }

    const requestedIds = Array.from(new Set(items.map((item) => item.productId)));
    const dbProducts = await products.find({ id: { $in: requestedIds } }).toArray();
    const productMap = new Map(dbProducts.map((p) => [p.id, p]));

    const resolvedItems: OrderItem[] = [];
    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) {
        throw new AppError(`Product ${item.productId} not found`, 404);
      }
      if (product.stock < item.quantity) {
        throw new AppError(
          `Insufficient stock for ${product.name}. Available: ${product.stock}`,
          400
        );
      }

      const effectivePrice =
        product.discountPrice && product.discountPrice > 0
          ? product.discountPrice
          : product.price;

      resolvedItems.push({
        productId: product.id,
        name: product.name,
        image: product.image,
        unit: product.unit,
        price: effectivePrice,
        quantity: item.quantity,
        storeId: product.storeId,
        storeName: product.storeName,
      });
    }

    // Group items by storeId so each store manager receives their store's order
    const itemsByStore = new Map<string, OrderItem[]>();
    for (const item of resolvedItems) {
      const existing = itemsByStore.get(item.storeId) ?? [];
      existing.push(item);
      itemsByStore.set(item.storeId, existing);
    }

    const totalCartSubtotal = resolvedItems.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0
    );

    let totalDiscount = 0;
    let normalizedCouponCode: string | undefined;

    if (couponCode && couponCode.trim()) {
      normalizedCouponCode = couponCode.trim().toUpperCase();
      const coupon = await coupons.findOne({ code: normalizedCouponCode });
      totalDiscount = validateAndComputeCouponDiscount(coupon, totalCartSubtotal);
      await coupons.updateOne({ code: normalizedCouponCode }, { $inc: { usedCount: 1 } });
    }

    const nowIso = new Date().toISOString();
    const createdOrders: Order[] = [];
    const createdTransactions: Transaction[] = [];
    let remainingDiscount = totalDiscount;
    const storeEntries = Array.from(itemsByStore.entries());

    for (let idx = 0; idx < storeEntries.length; idx++) {
      const [storeId, storeItems] = storeEntries[idx];
      const storeName = storeItems[0].storeName;
      const subtotal = storeItems.reduce((sum, i) => sum + i.price * i.quantity, 0);

      const discount =
        idx === storeEntries.length - 1
          ? remainingDiscount
          : Math.round((subtotal / totalCartSubtotal) * totalDiscount);
      remainingDiscount = Math.max(0, remainingDiscount - discount);

      const deliveryZone = getDeliveryZone(deliveryInfo.district);
      const deliveryCharge = calculateDeliveryCharge(subtotal, deliveryInfo.district);
      const totalAmount = Math.max(0, subtotal - discount + deliveryCharge);
      const orderNumber = generateOrderNumber();
      const transactionId = generateTransactionId(paymentMethod);

      const newOrder: Order = {
        id: generateId("ord"),
        orderNumber,
        customerId: customer.id,
        customerName: deliveryInfo.customerName || customer.name,
        customerEmail: customer.email,
        storeId,
        storeName,
        items: storeItems,
        subtotal,
        discount,
        ...(normalizedCouponCode ? { couponCode: normalizedCouponCode } : {}),
        deliveryCharge,
        totalAmount,
        paymentMethod,
        paymentStatus: "Unpaid",
        orderStatus: "Pending",
        transactionId,
        deliveryInfo: {
          ...deliveryInfo,
          deliveryZone,
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const newTransaction: Transaction = {
        id: generateId("tx"),
        transactionId,
        orderNumber,
        customerName: newOrder.customerName,
        customerEmail: customer.email,
        storeName,
        amount: totalAmount,
        method: paymentMethod,
        paymentStatus: "Unpaid",
        timestamp: nowIso,
      };

      await Promise.all([
        orders.insertOne(newOrder),
        transactions.insertOne(newTransaction),
      ]);

      createdOrders.push(stripMongoId(newOrder));
      createdTransactions.push(stripMongoId(newTransaction));
    }

    // Decrement stock for ordered products
    await Promise.all(
      resolvedItems.map((item) =>
        products.updateOne({ id: item.productId }, { $inc: { stock: -item.quantity } })
      )
    );

    res.status(201).json({
      success: true,
      message: "Order placed successfully",
      order: createdOrders[0],
      orders: createdOrders,
      transaction: createdTransactions[0],
    });
  })
);

orderRouter.get(
  "/my",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { orders } = await getCollections();
    const list = await orders
      .find({ customerId: req.user!.id }, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      orders: list.map(stripMongoId),
    });
  })
);

orderRouter.patch(
  "/:id/cancel",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const { orders, products } = await getCollections();

    const order = await orders.findOne({ id });
    if (!order) {
      throw new AppError("Order not found", 404);
    }

    if (order.customerId !== req.user!.id && req.user!.role !== "admin") {
      throw new AppError("You can only cancel your own orders", 403);
    }

    if (order.orderStatus !== "Pending" && order.orderStatus !== "Confirm") {
      throw new AppError(
        `Orders in "${order.orderStatus}" status can no longer be cancelled`,
        400
      );
    }

    const updatedAt = new Date().toISOString();
    await orders.updateOne(
      { id },
      { $set: { orderStatus: "Cancel", updatedAt } }
    );

    await Promise.all(
      order.items.map((item) =>
        products.updateOne({ id: item.productId }, { $inc: { stock: item.quantity } })
      )
    );

    const updated = await orders.findOne({ id }, { projection: { _id: 0 } });

    res.json({
      success: true,
      message: "Order cancelled successfully",
      order: stripMongoId(updated!),
    });
  })
);

managerOrderRouter.get(
  "/",
  authenticate,
  authorizeRoles("manager"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const storeId = req.user?.storeId;
    if (!storeId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { orders } = await getCollections();
    const filter: Record<string, unknown> = { storeId };

    if (typeof req.query.status === "string" && req.query.status !== "All") {
      filter.orderStatus = req.query.status;
    }

    const list = await orders
      .find(filter, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      orders: list.map(stripMongoId),
    });
  })
);

managerOrderRouter.patch(
  "/:id/status",
  authenticate,
  authorizeRoles("manager"),
  validateBody(updateStatusSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const { orderStatus } = req.body as z.infer<typeof updateStatusSchema>;
    const managerStoreId = req.user?.storeId;

    if (!managerStoreId) {
      throw new AppError("No store assigned to this manager account", 403);
    }

    const { orders, transactions, products } = await getCollections();
    const order = await orders.findOne({ id });
    if (!order) {
      throw new AppError("Order not found", 404);
    }

    if (order.storeId !== managerStoreId) {
      throw new AppError("You can only manage orders for your assigned store", 403);
    }

    const updatedAt = new Date().toISOString();
    const orderUpdates: Partial<Order> = {
      orderStatus,
      updatedAt,
    };

    if (orderStatus === "Delivered" && order.paymentMethod === "Cash on Delivery") {
      orderUpdates.paymentStatus = "Paid";
      await transactions.updateOne(
        { transactionId: order.transactionId },
        { $set: { paymentStatus: "Paid", timestamp: updatedAt } }
      );
    }

    if (orderStatus === "Cancel" && order.orderStatus !== "Cancel") {
      await Promise.all(
        order.items.map((item) =>
          products.updateOne({ id: item.productId }, { $inc: { stock: item.quantity } })
        )
      );
    }

    await orders.updateOne({ id }, { $set: orderUpdates });
    const updated = await orders.findOne({ id }, { projection: { _id: 0 } });

    res.json({
      success: true,
      message: `Order status updated to ${orderStatus}`,
      order: stripMongoId(updated!),
    });
  })
);

export { orderRouter, managerOrderRouter };
