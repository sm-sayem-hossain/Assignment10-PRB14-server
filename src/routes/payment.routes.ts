import { Router, type Request, type Response } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { env } from "../config/env";
import { getCollections } from "../config/db";
import { authenticate } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, OrderStatus, PaymentStatus } from "../types";
import { AppError } from "../utils/AppError";
import { stripMongoId } from "../utils/helpers";

const router = Router();

const initPaymentSchema = z.object({
  orderId: z.string().trim().min(1, "Order ID is required"),
});

const verifyStripeSchema = z.object({
  sessionId: z.string().trim().min(1, "Stripe session ID is required"),
  transactionId: z.string().trim().optional(),
});

function getStripeClient(): Stripe | null {
  if (!env.stripeSecretKey || env.stripeSecretKey.startsWith("sk_test_your_")) {
    return null;
  }
  return new Stripe(env.stripeSecretKey);
}

function hasRealSslCommerzConfig(): boolean {
  return Boolean(
    env.sslcommerzStoreId &&
      env.sslcommerzStorePass &&
      !env.sslcommerzStoreId.startsWith("your_") &&
      !env.sslcommerzStorePass.startsWith("your_")
  );
}

async function updateOrderAndTransactionPayment(params: {
  transactionId?: string;
  orderId?: string;
  paymentStatus: PaymentStatus;
  nextOrderStatusIfPending?: OrderStatus;
}) {
  const { orders, transactions } = await getCollections();
  const query = params.orderId
    ? { id: params.orderId }
    : { transactionId: params.transactionId };

  const order = await orders.findOne(query);
  if (!order) {
    return { order: null, transaction: null };
  }

  const nowIso = new Date().toISOString();
  const orderUpdates: Record<string, unknown> = {
    paymentStatus: params.paymentStatus,
    updatedAt: nowIso,
  };

  if (params.nextOrderStatusIfPending && order.orderStatus === "Pending") {
    orderUpdates.orderStatus = params.nextOrderStatusIfPending;
  }

  await Promise.all([
    orders.updateOne({ id: order.id }, { $set: orderUpdates }),
    transactions.updateOne(
      { transactionId: order.transactionId },
      { $set: { paymentStatus: params.paymentStatus, timestamp: nowIso } }
    ),
  ]);

  const [updatedOrder, updatedTx] = await Promise.all([
    orders.findOne({ id: order.id }, { projection: { _id: 0 } }),
    transactions.findOne({ transactionId: order.transactionId }, { projection: { _id: 0 } }),
  ]);

  return {
    order: updatedOrder ? stripMongoId(updatedOrder) : null,
    transaction: updatedTx ? stripMongoId(updatedTx) : null,
  };
}

function extractTranId(req: Request): string {
  const fromBody = (req.body as Record<string, unknown> | undefined)?.tran_id;
  const fromQuery = req.query.tran_id;
  return String(fromBody || fromQuery || "").trim();
}

router.post(
  "/sslcommerz/init",
  authenticate,
  validateBody(initPaymentSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { orderId } = req.body as z.infer<typeof initPaymentSchema>;
    const { orders } = await getCollections();

    const order = await orders.findOne({ id: orderId });
    if (!order) {
      throw new AppError("Order not found", 404);
    }

    if (order.customerId !== req.user!.id && req.user!.role !== "admin") {
      throw new AppError("Unauthorized access to order payment", 403);
    }

    if (!hasRealSslCommerzConfig()) {
      const demoSuccessUrl = `${env.serverUrl}/api/payments/sslcommerz/success?tran_id=${encodeURIComponent(order.transactionId)}`;
      res.json({
        success: true,
        mode: "sandbox-fallback",
        message: "SSLCommerz credentials not configured; returning local callback URL",
        gatewayUrl: demoSuccessUrl,
        transactionId: order.transactionId,
      });
      return;
    }

    const sslBaseUrl = env.sslcommerzIsLive
      ? "https://securepay.sslcommerz.com/gwprocess/v4/api.php"
      : "https://sandbox.sslcommerz.com/gwprocess/v4/api.php";

    const payload = new URLSearchParams({
      store_id: env.sslcommerzStoreId,
      store_passwd: env.sslcommerzStorePass,
      total_amount: String(order.totalAmount),
      currency: "BDT",
      tran_id: order.transactionId,
      success_url: `${env.serverUrl}/api/payments/sslcommerz/success?tran_id=${encodeURIComponent(order.transactionId)}`,
      fail_url: `${env.serverUrl}/api/payments/sslcommerz/fail?tran_id=${encodeURIComponent(order.transactionId)}`,
      cancel_url: `${env.serverUrl}/api/payments/sslcommerz/cancel?tran_id=${encodeURIComponent(order.transactionId)}`,
      ipn_url: `${env.serverUrl}/api/payments/sslcommerz/ipn`,
      shipping_method: "YES",
      product_name: order.items.map((i) => i.name).join(", ").slice(0, 200),
      product_category: "Groceries",
      product_profile: "general",
      cus_name: order.deliveryInfo.customerName,
      cus_email: order.customerEmail,
      cus_add1: order.deliveryInfo.deliveryAddress,
      cus_city: "Dhaka",
      cus_country: "Bangladesh",
      cus_phone: order.deliveryInfo.contactNumber,
      ship_name: order.deliveryInfo.customerName,
      ship_add1: order.deliveryInfo.deliveryAddress,
      ship_city: "Dhaka",
      ship_country: "Bangladesh",
    });

    const response = await fetch(sslBaseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: payload.toString(),
    });

    const result = (await response.json()) as {
      status?: string;
      GatewayPageURL?: string;
      failedreason?: string;
    };

    if (!response.ok || result.status !== "SUCCESS" || !result.GatewayPageURL) {
      throw new AppError(
        result.failedreason || "Failed to initialize SSLCommerz payment session",
        502
      );
    }

    res.json({
      success: true,
      mode: env.sslcommerzIsLive ? "live" : "sandbox",
      gatewayUrl: result.GatewayPageURL,
      transactionId: order.transactionId,
    });
  })
);

const handleSslSuccess = asyncHandler(async (req: Request, res: Response) => {
  const tranId = extractTranId(req);
  if (!tranId) {
    res.redirect(302, `${env.clientUrl}/payment/fail?reason=missing_transaction`);
    return;
  }

  const { order } = await updateOrderAndTransactionPayment({
    transactionId: tranId,
    paymentStatus: "Paid",
    nextOrderStatusIfPending: "Confirm",
  });

  const orderParam = order ? `&orderNumber=${encodeURIComponent(order.orderNumber)}` : "";
  res.redirect(
    302,
    `${env.clientUrl}/payment/success?tran_id=${encodeURIComponent(tranId)}${orderParam}`
  );
});

const handleSslFail = asyncHandler(async (req: Request, res: Response) => {
  const tranId = extractTranId(req);
  if (tranId) {
    await updateOrderAndTransactionPayment({
      transactionId: tranId,
      paymentStatus: "Failed",
    });
  }

  res.redirect(
    302,
    `${env.clientUrl}/payment/fail?tran_id=${encodeURIComponent(tranId)}`
  );
});

const handleSslCancel = asyncHandler(async (req: Request, res: Response) => {
  const tranId = extractTranId(req);
  if (tranId) {
    await updateOrderAndTransactionPayment({
      transactionId: tranId,
      paymentStatus: "Unpaid",
    });
  }

  res.redirect(
    302,
    `${env.clientUrl}/payment/cancel?tran_id=${encodeURIComponent(tranId)}`
  );
});

router.post("/sslcommerz/success", handleSslSuccess);
router.get("/sslcommerz/success", handleSslSuccess);
router.post("/sslcommerz/fail", handleSslFail);
router.get("/sslcommerz/fail", handleSslFail);
router.post("/sslcommerz/cancel", handleSslCancel);
router.get("/sslcommerz/cancel", handleSslCancel);

router.post(
  "/sslcommerz/ipn",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as Record<string, string | undefined>;
    const tranId = body.tran_id || "";
    const status = (body.status || "").toUpperCase();

    if (tranId && (status === "VALID" || status === "VALIDATED")) {
      await updateOrderAndTransactionPayment({
        transactionId: tranId,
        paymentStatus: "Paid",
        nextOrderStatusIfPending: "Confirm",
      });
    } else if (tranId && status === "FAILED") {
      await updateOrderAndTransactionPayment({
        transactionId: tranId,
        paymentStatus: "Failed",
      });
    }

    res.json({ success: true });
  })
);

router.post(
  "/stripe/init",
  authenticate,
  validateBody(initPaymentSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { orderId } = req.body as z.infer<typeof initPaymentSchema>;
    const { orders } = await getCollections();

    const order = await orders.findOne({ id: orderId });
    if (!order) {
      throw new AppError("Order not found", 404);
    }

    if (order.customerId !== req.user!.id && req.user!.role !== "admin") {
      throw new AppError("Unauthorized access to order payment", 403);
    }

    const stripe = getStripeClient();
    if (!stripe) {
      throw new AppError(
        "Stripe secret key is not configured on the server",
        503
      );
    }

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = order.items.map(
      (item) => ({
        price_data: {
          currency: "bdt",
          product_data: {
            name: item.name,
            description: `${item.unit} - ${item.storeName}`,
          },
          unit_amount: Math.round(item.price * 100),
        },
        quantity: item.quantity,
      })
    );

    if (order.deliveryCharge > 0) {
      lineItems.push({
        price_data: {
          currency: "bdt",
          product_data: {
            name: "GreenBasket Home Delivery",
          },
          unit_amount: Math.round(order.deliveryCharge * 100),
        },
        quantity: 1,
      });
    }

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      mode: "payment",
      customer_email: order.customerEmail,
      line_items: lineItems,
      metadata: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        transactionId: order.transactionId,
      },
      success_url: `${env.clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&tran_id=${encodeURIComponent(order.transactionId)}`,
      cancel_url: `${env.clientUrl}/payment/cancel?tran_id=${encodeURIComponent(order.transactionId)}`,
    });

    res.json({
      success: true,
      sessionId: session.id,
      url: session.url,
      transactionId: order.transactionId,
    });
  })
);

router.post(
  "/stripe/verify",
  validateBody(verifyStripeSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { sessionId, transactionId } = req.body as z.infer<typeof verifyStripeSchema>;
    const stripe = getStripeClient();

    if (!stripe) {
      throw new AppError("Stripe secret key is not configured on the server", 503);
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const resolvedTranId =
      session.metadata?.transactionId || transactionId || "";
    const resolvedOrderId = session.metadata?.orderId;

    if (!resolvedTranId && !resolvedOrderId) {
      throw new AppError("Unable to match Stripe session to an order", 400);
    }

    const isPaid = session.payment_status === "paid";
    const paymentStatus: PaymentStatus = isPaid ? "Paid" : "Unpaid";

    const { order, transaction } = await updateOrderAndTransactionPayment({
      orderId: resolvedOrderId,
      transactionId: resolvedTranId,
      paymentStatus,
      nextOrderStatusIfPending: isPaid ? "Confirm" : undefined,
    });

    if (!order) {
      throw new AppError("Associated order not found", 404);
    }

    res.json({
      success: true,
      verified: isPaid,
      paymentStatus,
      order,
      transaction,
    });
  })
);

export default router;
