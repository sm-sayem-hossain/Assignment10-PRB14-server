# GreenBasket Server

Backend REST API for **GreenBasket - Smart Grocery Marketplace & Delivery System**, built with Node.js, Express 5, TypeScript, and MongoDB.

## Live Links

- **Live Server URL:** `https://assignment10-prb14-server.vercel.app`
- **Health Check:** `https://assignment10-prb14-server.vercel.app/api/health`
- **Live Client URL:** `https://assignment10-prb14.vercel.app`
- **Server Repository:** `https://github.com/sm-sayem-hossain/Assignment10-PRB14-server`
- **Client Repository:** `https://github.com/sm-sayem-hossain/Assignment10-PRB14`

## Purpose

GreenBasket connects customers, store managers, and platform administrators around a curated grocery marketplace. This server provides JWT authentication and role-based access control, multi-store product search/filtering/pagination, order placement with inventory tracking, SSLCommerz and Stripe payment processing, coupon validation, verified-purchase product reviews, wishlists, MongoDB aggregation analytics, and a multi-key Groq AI grocery shopping assistant (with automatic rate-limit failover and optional Google Gemini support).

## Tech Stack & Key NPM Packages

- **express** (`^5.1.0`): HTTP routing and middleware pipeline
- **mongodb** (`^6.15.0`): Native MongoDB driver with serverless-safe connection caching and aggregation pipelines
- **typescript** (`^5.8.2`) & **tsx** (`^4.19.3`): Strict type checking and rapid local development
- **bcryptjs** (`^2.4.3`): Password hashing and verification
- **jsonwebtoken** (`^9.0.2`): Stateless JWT authentication
- **zod** (`^3.24.2`): Request body schema validation
- **stripe** (`^17.7.0`): Stripe Checkout session creation and payment verification
- **cors** (`^2.8.5`): Cross-origin resource sharing with credentials support
- **dotenv** (`^16.4.7`): Environment variable loading

## Project Structure

```text
Assignment10-PRB14-server/
├── api/
│   └── index.ts              # Vercel serverless entry point
├── src/
│   ├── config/
│   │   ├── db.ts             # Cached MongoDB connection, collections, and indexes
│   │   └── env.ts            # Environment variable configuration
│   ├── data/
│   │   └── seedData.ts       # Initial stores, users, products, orders, transactions, coupons, reviews
│   ├── middleware/
│   │   ├── auth.ts           # JWT authenticate & authorizeRoles guards
│   │   ├── errorHandler.ts   # Async wrapper, 404 handler, and global error handler
│   │   └── validate.ts       # Zod request body validation middleware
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
│   │   └── wishlist.routes.ts
│   ├── types/
│   │   └── index.ts          # Shared TypeScript domain interfaces
│   ├── utils/
│   │   ├── AppError.ts
│   │   ├── helpers.ts
│   │   └── pricing.ts
│   ├── app.ts                # Express app configuration and route mounting
│   ├── index.ts              # Local HTTP server entry point
│   └── seed.ts               # Database seed script
├── .env.example
├── tsconfig.json
├── vercel.json
└── package.json
```

## Environment Setup

Copy `.env.example` to `.env` and fill in your values:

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
GEMINI_API_KEY=optional_google_gemini_api_key
SSLCOMMERZ_STORE_ID=your_sslcommerz_store_id
SSLCOMMERZ_STORE_PASS=your_sslcommerz_store_password
SSLCOMMERZ_IS_LIVE=false
STRIPE_SECRET_KEY=sk_test_your_stripe_secret_key
```

## Scripts

```bash
npm install          # Install dependencies
npm run dev          # Start local dev server with tsx watch
npm run seed         # Seed initial GreenBasket collections (password: Password1)
npm run build        # Compile TypeScript to dist/
npm start            # Run compiled production build
```

## API Endpoints Overview

### Health
- `GET /` - Service banner and version
- `GET /api/health` - Application and MongoDB ping status

### Authentication (`/api/auth`)
- `POST /api/auth/register` - Register customer or store manager (enforces uppercase, lowercase, min 6 chars; auto-creates store for managers)
- `POST /api/auth/login` - Authenticate with email/password (blocks deactivated manager accounts)
- `POST /api/auth/google` - Google social login/registration
- `GET /api/auth/me` - Current authenticated user profile and assigned store
- `PATCH /api/auth/profile` - Update personal and store profile fields

### Stores & Products
- `GET /api/stores` - List grocery stores (`?activeOnly=true`, `?search=`)
- `GET /api/stores/:id` - Fetch single store by ID or slug
- `GET /api/products` - Advanced search, category, store, organic, stock, discount, price range, sorting, and pagination
- `GET /api/products/:id` - Product details with store metadata and customer reviews
- `GET /api/manager/products` - Manager's store-scoped product list
- `POST /api/products` - Create product (Manager only, scoped to `req.user.storeId`)
- `PATCH /api/products/:id` - Update own store product (Manager only)
- `DELETE /api/products/:id` - Delete own store product (Manager only)

### Orders & Coupons
- `POST /api/orders` - Create order(s), validate coupon, compute delivery fee, create transaction, decrement stock
- `GET /api/orders/my` - Customer's order history
- `PATCH /api/orders/:id/cancel` - Cancel Pending/Confirm order and restore stock
- `GET /api/manager/orders` - Manager's store-scoped orders
- `PATCH /api/manager/orders/:id/status` - Update order lifecycle status (`Pending`, `Confirm`, `Processing`, `Ready for Delivery`, `Out for Delivery`, `Delivered`, `Cancel`)
- `GET /api/coupons` - List discount coupons
- `POST /api/coupons` - Create discount coupon (Admin only)
- `PATCH /api/coupons/:id/toggle` - Toggle coupon active status (Admin only)
- `POST /api/coupons/validate` - Validate coupon expiration, usage limit, minimum order, and compute discount

### Payments (`/api/payments`)
- `POST /api/payments/sslcommerz/init` - Initialize SSLCommerz payment gateway session
- `POST|GET /api/payments/sslcommerz/success` - Mark order/transaction `Paid` and redirect to client success route
- `POST|GET /api/payments/sslcommerz/fail` - Mark order/transaction `Failed` and redirect to client fail route
- `POST|GET /api/payments/sslcommerz/cancel` - Mark order/transaction `Unpaid` and redirect to client cancel route
- `POST /api/payments/sslcommerz/ipn` - Instant Payment Notification handler
- `POST /api/payments/stripe/init` - Create Stripe Checkout session
- `POST /api/payments/stripe/verify` - Verify Stripe Checkout session and update MongoDB records

### Reviews & Wishlist
- `GET /api/reviews` & `GET /api/reviews/:productId` - Fetch product reviews
- `POST /api/reviews` - Submit verified-purchase review and recalculate product average rating
- `GET /api/wishlist` - Fetch authenticated user's saved products
- `POST /api/wishlist/toggle` - Add or remove product from wishlist
- `DELETE /api/wishlist/:productId` - Remove product from wishlist

### Analytics & Admin
- `GET /api/analytics/admin` - Platform-wide metrics via MongoDB aggregation pipelines (Admin only)
- `GET /api/analytics/manager` - Store-scoped inventory and sales metrics via MongoDB aggregation pipelines (Manager only)
- `GET /api/analytics/customer` - Customer order summary and recent orders via MongoDB aggregation pipelines
- `GET /api/admin/managers` - List all store managers and their stores (Admin only)
- `PATCH /api/admin/managers/:id/toggle` - Activate/deactivate manager account and assigned store (Admin only)
- `GET /api/admin/transactions` - View and filter transactions by `paymentStatus` or search query (Admin only)

### AI Grocery Assistant & Admin Provider Controls
- `POST /api/ai/chat` - Grounded AI grocery assistant using live MongoDB catalog products with multi-key Groq failover, cooldown handling on `429`/errors, and graceful offline fallback
- `GET /api/admin/ai/status` - Masked provider keys, active model, auto-failover flag, latency, token usage, and cooldown state (Admin only)
- `PATCH /api/admin/ai/config` - Switch active model, preferred provider key, or auto-failover setting live (Admin only)
- `POST /api/admin/ai/test` - Run a live connectivity/latency test against a specific provider key (Admin only)
- `POST /api/admin/ai/reset-stats` - Reset AI provider usage counters and cooldown timers (Admin only)
