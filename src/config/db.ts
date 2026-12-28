import { Collection, Db, MongoClient } from "mongodb";
import { env } from "./env";
import type {
  Coupon,
  GroceryProduct,
  GroceryStore,
  Order,
  ProductReview,
  Transaction,
  UserDocument,
  WishlistItem,
} from "../types";

interface MongoCache {
  client: MongoClient | null;
  db: Db | null;
  promise: Promise<{ client: MongoClient; db: Db }> | null;
  indexesInitialized: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __greenBasketMongoCache: MongoCache | undefined;
}

const cache: MongoCache = global.__greenBasketMongoCache ?? {
  client: null,
  db: null,
  promise: null,
  indexesInitialized: false,
};

global.__greenBasketMongoCache = cache;

export async function connectToDatabase(): Promise<{ client: MongoClient; db: Db }> {
  if (cache.client && cache.db) {
    return { client: cache.client, db: cache.db };
  }

  if (!env.mongodbUri) {
    throw new Error("MONGODB_URI is not configured in environment variables");
  }

  if (!cache.promise) {
    const client = new MongoClient(env.mongodbUri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
      socketTimeoutMS: 20000,
    });

    cache.promise = client
      .connect()
      .then((connectedClient) => {
        const db = connectedClient.db(env.dbName);
        cache.client = connectedClient;
        cache.db = db;
        return { client: connectedClient, db };
      })
      .catch((error) => {
        cache.promise = null;
        throw error;
      });
  }

  const connection = await cache.promise;

  if (!cache.indexesInitialized) {
    cache.indexesInitialized = true;
    ensureIndexes(connection.db).catch((err) => {
      console.error("Failed to initialize MongoDB indexes:", err);
      cache.indexesInitialized = false;
    });
  }

  return connection;
}

export async function getDb(): Promise<Db> {
  const { db } = await connectToDatabase();
  return db;
}

export async function getCollections() {
  const db = await getDb();
  return {
    users: db.collection<UserDocument>("users"),
    stores: db.collection<GroceryStore>("stores"),
    products: db.collection<GroceryProduct>("products"),
    orders: db.collection<Order>("orders"),
    transactions: db.collection<Transaction>("transactions"),
    coupons: db.collection<Coupon>("coupons"),
    reviews: db.collection<ProductReview>("reviews"),
    wishlists: db.collection<WishlistItem>("wishlists"),
    aiConfig: db.collection<AiConfigDoc>("ai_config"),
    aiUsage: db.collection<AiUsageDoc>("ai_usage"),
    subscribers: db.collection<SubscriberDoc>("subscribers"),
  };
}

export interface SubscriberDoc {
  id: string;
  email: string;
  source: "footer";
  subscribedAt: string;
}

export interface AiConfigDoc {
  id: "default";
  activeProviderId: string;
  activeModel: string;
  autoFailover: boolean;
  updatedAt: string;
}

export interface GroqRateLimitInfo {
  limitRequests?: number | null;
  remainingRequests?: number | null;
  resetRequests?: string | null;
  limitTokens?: number | null;
  remainingTokens?: number | null;
  resetTokens?: string | null;
  updatedAt: string;
}

export interface AiUsageDoc {
  keyId: string;
  label: string;
  provider: "groq";
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  rateLimitHits: number;
  totalTokens: number;
  lastModel?: string;
  lastStatus?: "ok" | "rate_limited" | "error";
  lastError?: string | null;
  lastUsedAt?: string | null;
  cooldownUntil?: string | null;
  rateLimits?: GroqRateLimitInfo | null;
}

export type Collections = Awaited<ReturnType<typeof getCollections>>;
export type TypedCollection<T extends object> = Collection<T>;

export async function ensureIndexes(db?: Db): Promise<void> {
  const targetDb = db ?? (await getDb());

  await Promise.all([
    targetDb.collection("users").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("users").createIndex({ email: 1 }, { unique: true }),
    targetDb.collection("users").createIndex({ role: 1, storeId: 1 }),

    targetDb.collection("stores").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("stores").createIndex({ slug: 1 }, { unique: true }),
    targetDb.collection("stores").createIndex({ managerId: 1 }),

    targetDb.collection("products").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("products").createIndex({ storeId: 1, category: 1 }),
    targetDb.collection("products").createIndex({ name: "text", description: "text", category: "text" }),
    targetDb.collection("products").createIndex({ price: 1, stock: 1, organic: 1 }),

    targetDb.collection("orders").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("orders").createIndex({ orderNumber: 1 }, { unique: true }),
    targetDb.collection("orders").createIndex({ customerId: 1, createdAt: -1 }),
    targetDb.collection("orders").createIndex({ storeId: 1, orderStatus: 1, createdAt: -1 }),
    targetDb.collection("orders").createIndex({ transactionId: 1 }),

    targetDb.collection("transactions").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("transactions").createIndex({ transactionId: 1 }, { unique: true }),
    targetDb.collection("transactions").createIndex({ paymentStatus: 1, timestamp: -1 }),

    targetDb.collection("coupons").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("coupons").createIndex({ code: 1 }, { unique: true }),

    targetDb.collection("reviews").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("reviews").createIndex({ productId: 1, createdAt: -1 }),
    targetDb.collection("reviews").createIndex({ productId: 1, userId: 1 }, { unique: true }),

    targetDb.collection("wishlists").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("wishlists").createIndex({ userId: 1, productId: 1 }, { unique: true }),

    targetDb.collection("subscribers").createIndex({ id: 1 }, { unique: true }),
    targetDb.collection("subscribers").createIndex({ email: 1 }, { unique: true }),
    targetDb.collection("subscribers").createIndex({ subscribedAt: -1 }),
  ]);
}
