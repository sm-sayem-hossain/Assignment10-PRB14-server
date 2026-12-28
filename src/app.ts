import cors, { type CorsOptions } from "cors";
import express, { type Request, type Response } from "express";
import { connectToDatabase } from "./config/db";
import { env } from "./config/env";
import { globalErrorHandler, notFoundHandler } from "./middleware/errorHandler";
import adminRouter from "./routes/admin.routes";
import aiRouter from "./routes/ai.routes";
import analyticsRouter from "./routes/analytics.routes";
import authRouter from "./routes/auth.routes";
import couponRouter from "./routes/coupon.routes";
import { managerOrderRouter, orderRouter } from "./routes/order.routes";
import paymentRouter from "./routes/payment.routes";
import { managerProductRouter, productRouter } from "./routes/product.routes";
import reviewRouter from "./routes/review.routes";
import storeRouter from "./routes/store.routes";
import { adminSubscriberRouter, subscriberRouter } from "./routes/subscriber.routes";
import wishlistRouter from "./routes/wishlist.routes";

const app = express();

const allowedOrigins = new Set<string>([
  "http://localhost:3000",
  "http://localhost:3010",
  env.clientUrl,
]);

if (process.env.ALLOWED_ORIGINS) {
  for (const origin of process.env.ALLOWED_ORIGINS.split(",")) {
    const trimmed = origin.trim().replace(/\/+$/, "");
    if (trimmed) allowedOrigins.add(trimmed);
  }
}

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    if (!origin) {
      callback(null, true);
      return;
    }

    const normalized = origin.replace(/\/+$/, "");
    if (allowedOrigins.has(normalized)) {
      callback(null, true);
      return;
    }

    callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/", (_req: Request, res: Response) => {
  res.json({
    success: true,
    name: "GreenBasket API",
    version: "1.0.0",
    status: "running",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/health", async (_req: Request, res: Response) => {
  let database: "connected" | "not_configured" | "error" = "not_configured";

  if (env.mongodbUri) {
    try {
      const { db } = await connectToDatabase();
      await db.command({ ping: 1 });
      database = "connected";
    } catch {
      database = "error";
    }
  }

  res.status(database === "error" ? 503 : 200).json({
    success: database !== "error",
    status: database === "error" ? "degraded" : "ok",
    database,
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/auth", authRouter);
app.use("/api/stores", storeRouter);
app.use("/api/products", productRouter);
app.use("/api/manager/products", managerProductRouter);
app.use("/api/coupons", couponRouter);
app.use("/api/orders", orderRouter);
app.use("/api/manager/orders", managerOrderRouter);
app.use("/api/payments", paymentRouter);
app.use("/api/reviews", reviewRouter);
app.use("/api/wishlist", wishlistRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/subscribers", subscriberRouter);
app.use("/api/admin/subscribers", adminSubscriberRouter);
app.use("/api/admin", adminRouter);
app.use("/api/ai", aiRouter);

app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
