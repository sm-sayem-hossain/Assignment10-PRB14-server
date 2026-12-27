import app from "./app";
import { connectToDatabase } from "./config/db";
import { env } from "./config/env";

async function startServer() {
  if (env.mongodbUri) {
    try {
      await connectToDatabase();
      console.log(`Connected to MongoDB database: ${env.dbName}`);
    } catch (error) {
      console.error("Initial MongoDB connection failed:", error);
    }
  } else {
    console.warn("MONGODB_URI is not set. Database endpoints will return errors until configured.");
  }

  app.listen(env.port, () => {
    console.log(`GreenBasket server listening on port ${env.port}`);
  });
}

startServer();
