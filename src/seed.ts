import bcrypt from "bcryptjs";
import { connectToDatabase, ensureIndexes, getCollections } from "./config/db";
import {
  SEED_COUPONS,
  SEED_ORDERS,
  SEED_PRODUCTS,
  SEED_REVIEWS,
  SEED_STORES,
  SEED_TRANSACTIONS,
  SEED_USERS,
} from "./data/seedData";

const DEFAULT_SEED_PASSWORD = "Password1";

export async function runSeed(options: { reset?: boolean } = {}): Promise<void> {
  const { client, db } = await connectToDatabase();
  await ensureIndexes(db);
  const collections = await getCollections();

  if (options.reset) {
    await Promise.all([
      collections.users.deleteMany({}),
      collections.stores.deleteMany({}),
      collections.products.deleteMany({}),
      collections.orders.deleteMany({}),
      collections.transactions.deleteMany({}),
      collections.coupons.deleteMany({}),
      collections.reviews.deleteMany({}),
      collections.wishlists.deleteMany({}),
    ]);
  }

  const passwordHash = await bcrypt.hash(DEFAULT_SEED_PASSWORD, 10);

  for (const store of SEED_STORES) {
    await collections.stores.updateOne(
      { id: store.id },
      { $setOnInsert: store },
      { upsert: true }
    );
  }

  for (const user of SEED_USERS) {
    await collections.users.updateOne(
      { id: user.id },
      {
        $setOnInsert: {
          ...user,
          email: user.email.toLowerCase(),
          passwordHash,
          authProvider: "local",
        },
      },
      { upsert: true }
    );
  }

  for (const product of SEED_PRODUCTS) {
    await collections.products.updateOne(
      { id: product.id },
      { $setOnInsert: product },
      { upsert: true }
    );
  }

  for (const order of SEED_ORDERS) {
    await collections.orders.updateOne(
      { id: order.id },
      { $setOnInsert: order },
      { upsert: true }
    );
  }

  for (const tx of SEED_TRANSACTIONS) {
    await collections.transactions.updateOne(
      { id: tx.id },
      { $setOnInsert: tx },
      { upsert: true }
    );
  }

  for (const coupon of SEED_COUPONS) {
    await collections.coupons.updateOne(
      { id: coupon.id },
      { $setOnInsert: coupon },
      { upsert: true }
    );
  }

  for (const review of SEED_REVIEWS) {
    await collections.reviews.updateOne(
      { id: review.id },
      { $setOnInsert: review },
      { upsert: true }
    );
  }

  console.log(
    `Seed completed: ${SEED_STORES.length} stores, ${SEED_USERS.length} users, ${SEED_PRODUCTS.length} products, ${SEED_ORDERS.length} orders, ${SEED_TRANSACTIONS.length} transactions, ${SEED_COUPONS.length} coupons, ${SEED_REVIEWS.length} reviews.`
  );

  await client.close();
}

if (require.main === module) {
  const shouldReset = process.argv.includes("--reset");
  runSeed({ reset: shouldReset })
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error("Database seeding failed:", err);
      process.exit(1);
    });
}
