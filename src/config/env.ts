import dotenv from "dotenv";

dotenv.config();

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || "development",
  mongodbUri: process.env.MONGODB_URI || "",
  dbName: process.env.DB_NAME || "greenbasket",
  jwtSecret: process.env.JWT_SECRET || "greenbasket-dev-fallback-secret-change-me",
  clientUrl: (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, ""),
  serverUrl: (process.env.SERVER_URL || "http://localhost:5000").replace(/\/+$/, ""),
  groqApiKey1: process.env.GROQ_API_KEY_1 || process.env.GROQ_API_KEY || "",
  groqApiKey2: process.env.GROQ_API_KEY_2 || "",
  groqDefaultModel: process.env.GROQ_DEFAULT_MODEL || "openai/gpt-oss-120b",
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  sslcommerzStoreId: process.env.SSLCOMMERZ_STORE_ID || "",
  sslcommerzStorePass: process.env.SSLCOMMERZ_STORE_PASS || "",
  sslcommerzIsLive: process.env.SSLCOMMERZ_IS_LIVE === "true",
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
};
