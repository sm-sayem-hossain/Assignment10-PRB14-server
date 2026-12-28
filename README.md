# GreenBasket Server

Backend REST API powering **GreenBasket**, a multi store grocery marketplace and cold chain delivery platform. Built with Node.js, Express 5, TypeScript, and the native MongoDB driver with serverless connection caching designed for Vercel deployment.

## Live Deployments and Repositories

| Resource | URL |
| :--- | :--- |
| Live Server API | https://assignment10-prb14-server.vercel.app |
| Health Check | https://assignment10-prb14-server.vercel.app/api/health |
| Live Client Application | https://assignment10-prb14.vercel.app |
| Server Repository | https://github.com/sm-sayem-hossain/Assignment10-PRB14-server |
| Client Repository | https://github.com/sm-sayem-hossain/Assignment10-PRB14 |

## Purpose and Architecture

The server coordinates authentication, strict role based authorization, store scoped inventory control, order processing, coupon validation, SSLCommerz and Stripe payments, verified purchase reviews, saved wishlists, newsletter subscriber management, MongoDB aggregation analytics, and a role aware Groq AI assistant with automatic multi key failover and live rate limit telemetry.

## Tech Stack and Key Packages

| Package | Version | Purpose |
| :--- | :--- | :--- |
| `express` | `^5.1.0` | HTTP routing and middleware pipeline |
| `mongodb` | `^6.15.0` | Native database driver, indexing, and aggregation pipelines |
| `typescript` / `tsx` | `^5.8.2` / `^4.19.3` | Strict typing and fast local watch execution |
| `bcryptjs` | `^2.4.3` | Password hashing and verification |
| `jsonwebtoken` | `^9.0.2` | Stateless JWT signing and verification |
| `zod` | `^3.24.2` | Request payload schema validation |
| `stripe` | `^17.7.0` | Stripe Checkout session creation and verification |
| `cors` | `^2.8.5` | Cross origin access control with credentials |
| `dotenv` | `^16.4.7` | Environment configuration loading |

## Project Structure

```text
Assignment10-PRB14-server/
├── api/
│   └── index.ts              # Vercel serverless handler
├── src/
│   ├── config/
│   │   ├── db.ts             # Cached MongoDB client, typed collections, and indexes
│   │   └── env.ts            # Environment variable bindings
│   ├── data/
│   │   └── seedData.ts       # Seed stores, accounts, products, orders, coupons, reviews
│   ├── middleware/
│   │   ├── auth.ts           # authenticate, optionalAuthenticate, authorizeRoles
│   │   ├── errorHandler.ts   # Async wrapper, 404 handler, global error handler
│   │   └── validate.ts       # Zod validation middleware
│   ├── routes/
│   │   ├── admin.routes.ts
│   │   ├── ai.routes.ts
│   │   ├── analytics.routes.ts
│   │   ├── auth.routes.ts
│   │   ├── coupon.routes.ts
│   │   ├── order.routes.ts
│   │   ├── payment.routes.ts
│   │   ├── product.routes.ts
│   │   ├── review.routes.ts
│   │   ├── store.routes.ts
│   │   ├── subscriber.routes.ts
│   │   └── wishlist.routes.ts
│   ├── types/
│   │   └── index.ts          # Domain interfaces
│   ├── utils/
│   │   ├── AppError.ts
│   │   ├── helpers.ts
│   │   └── pricing.ts
│   ├── app.ts                # Express setup and route mounting
│   ├── index.ts              # Local server entry point
│   └── seed.ts               # Database seed script
├── .env.example
├── tsconfig.json
├── vercel.json
└── package.json
```

## AI Grocery Assistant and Failover Engine

The AI subsystem (`src/routes/ai.routes.ts`) powers both the customer shopping assistant and the internal operational copilots while keeping token usage compact and resilient against upstream rate limits.

1. **Verified Role Aware Context:** `POST /api/ai/chat` runs `optionalAuthenticate`. When a valid JWT is present, the server resolves the user role directly from the database. Administrators receive live platform counts (customers, store managers, stores, products, low stock items, order totals, paid revenue, and subscriber count). Store Managers receive metrics strictly filtered by their `storeId`. Customers and guests receive only public catalogue and pricing data.
2. **Compact Grounded Prompting:** Incoming conversation history is capped to the last four turns at 360 characters each, and relevant catalog products are selected (including Banglish synonym expansion) up to 14 matching items. This prevents Groq `413 Request too large` payload errors on high reasoning models while maintaining accurate stock grounded answers.
3. **Multi Key Automatic Failover:** Supports primary (`GROQ_API_KEY_1`) and backup (`GROQ_API_KEY_2`) keys. If the active key returns `429` or an upstream error, the server places that slot into a five minute cooldown, records the failure in MongoDB, and retries seamlessly with the backup key before falling back to a local catalog matcher if all keys fail.
4. **Live Groq Rate Limit Telemetry:** Every Groq response (both success and error) is inspected for `x-ratelimit-limit-requests`, `x-ratelimit-remaining-requests`, `x-ratelimit-reset-requests`, `x-ratelimit-limit-tokens`, `x-ratelimit-remaining-tokens`, and `x-ratelimit-reset-tokens`. These snapshots persist inside MongoDB `aiUsage` and are exposed to `/api/admin/ai/status` so the Admin Console can display live remaining quota bars, reset countdowns, and last synced timestamps.
5. **Runtime Provider Controls:** Administrators can switch active models (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`), toggle automatic failover, test any individual key for connectivity and latency, inspect full error strings, and clear usage counters without redeploying the server.

## API Endpoints Reference

### Health and Public Utility

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Service banner and version |
| `GET` | `/api/health` | Application and MongoDB ping status |
| `POST` | `/api/subscribers` | Save a newsletter email with duplicate detection |

### Authentication (`/api/auth`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register a customer or store manager with password validation and automatic store creation for managers |
| `POST` | `/api/auth/login` | Email and password login; blocks deactivated manager accounts |
| `POST` | `/api/auth/google` | Google social login or registration |
| `GET` | `/api/auth/me` | Return authenticated user profile and assigned store |
| `PATCH` | `/api/auth/profile` | Update personal and store profile fields |

### Stores and Products

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/stores` | List grocery stores with optional `activeOnly` and `search` filters |
| `GET` | `/api/stores/:id` | Fetch single store by ID or slug |
| `GET` | `/api/products` | Search, category, store, organic, stock, discount, price range, sort, and paginate |
| `GET` | `/api/products/:id` | Product details with store metadata and verified reviews |
| `GET` | `/api/manager/products` | Manager product catalogue scoped to assigned store |
| `POST` | `/api/products` | Create product in assigned store (Manager only) |
| `PATCH` | `/api/products/:id` | Update product in assigned store (Manager only) |
| `DELETE` | `/api/products/:id` | Delete product in assigned store (Manager only) |

### Orders, Coupons, Reviews, and Wishlist

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/orders` | Create orders, validate coupons, compute delivery fees, log transaction, decrement stock |
| `GET` | `/api/orders/my` | Authenticated customer order history |
| `PATCH` | `/api/orders/:id/cancel` | Cancel eligible orders and restore stock |
| `GET` | `/api/manager/orders` | Incoming orders scoped to manager store |
| `PATCH` | `/api/manager/orders/:id/status` | Advance order lifecycle status |
| `GET` | `/api/coupons` | List discount coupons |
| `POST` | `/api/coupons` | Create discount coupon (Admin only) |
| `PATCH` | `/api/coupons/:id/toggle` | Activate or deactivate coupon (Admin only) |
| `POST` | `/api/coupons/validate` | Validate expiry, usage limit, minimum spend, and discount total |
| `GET` | `/api/reviews` and `/api/reviews/:productId` | Fetch product ratings and reviews |
| `POST` | `/api/reviews` | Submit verified purchase review and update average rating |
| `GET` | `/api/wishlist` | Fetch saved wishlist products |
| `POST` | `/api/wishlist/toggle` | Toggle a product inside the user wishlist |
| `DELETE` | `/api/wishlist/:productId` | Remove a product from the wishlist |

### Payments (`/api/payments`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/payments/sslcommerz/init` | Initialize SSLCommerz payment session |
| `POST` / `GET` | `/api/payments/sslcommerz/success` | Mark order and transaction Paid and redirect to client success page |
| `POST` / `GET` | `/api/payments/sslcommerz/fail` | Mark order and transaction Failed and redirect to fail page |
| `POST` / `GET` | `/api/payments/sslcommerz/cancel` | Mark order and transaction Unpaid and redirect to cancel page |
| `POST` | `/api/payments/sslcommerz/ipn` | Process Instant Payment Notification callback |
| `POST` | `/api/payments/stripe/init` | Create Stripe Checkout session |
| `POST` | `/api/payments/stripe/verify` | Verify Stripe payment and update MongoDB records |

### Analytics, Administration, and AI Controls

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/analytics/admin` | Platform analytics computed via MongoDB aggregation pipelines (Admin only) |
| `GET` | `/api/analytics/manager` | Store scoped sales and inventory metrics via aggregation (Manager only) |
| `GET` | `/api/analytics/customer` | Customer order summary and recent history via aggregation |
| `GET` | `/api/admin/managers` | List registered store managers and store status (Admin only) |
| `PATCH` | `/api/admin/managers/:id/toggle` | Activate or deactivate manager account and store (Admin only) |
| `GET` | `/api/admin/transactions` | Filterable transaction ledger (Admin only) |
| `GET` | `/api/admin/subscribers` | List newsletter subscribers (Admin only) |
| `DELETE` | `/api/admin/subscribers/:id` | Remove a subscriber record (Admin only) |
| `POST` | `/api/ai/chat` | Role aware Groq AI assistant with catalog grounding and failover |
| `GET` | `/api/admin/ai/status` | Masked keys, model state, usage totals, cooldowns, and live Groq rate limit snapshots |
| `PATCH` | `/api/admin/ai/config` | Switch active model, preferred key, or failover setting live |
| `POST` | `/api/admin/ai/test` | Test connectivity, latency, and sync live quota headers for a provider key |
| `POST` | `/api/admin/ai/reset-stats` | Clear provider usage counters and cooldown timers |

## Environment Setup

Copy `.env.example` to `.env` and populate the required values:

```env
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.mongodb.net/?retryWrites=true&w=majority
DB_NAME=greenbasket
JWT_SECRET=replace_with_a_strong_64_char_secret_key
CLIENT_URL=http://localhost:3000
SERVER_URL=http://localhost:5000
GROQ_API_KEY_1=gsk_your_primary_groq_api_key
GROQ_API_KEY_2=gsk_your_backup_groq_api_key
GROQ_DEFAULT_MODEL=openai/gpt-oss-120b
SSLCOMMERZ_STORE_ID=your_sslcommerz_store_id
SSLCOMMERZ_STORE_PASS=your_sslcommerz_store_password
SSLCOMMERZ_IS_LIVE=false
STRIPE_SECRET_KEY=sk_test_your_stripe_secret_key
```

## Scripts

```bash
npm install
npm run dev      # Local development server with tsx watch
npm run seed     # Populate initial collections (demo password: Password1)
npm run build    # Compile TypeScript into dist/
npm start        # Run compiled production build
```
