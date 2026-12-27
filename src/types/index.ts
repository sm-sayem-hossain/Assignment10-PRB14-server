import type { Request } from "express";

export type UserRole = "admin" | "manager" | "customer";

export interface SavedAddress {
  id: string;
  label: string;
  recipientName: string;
  contactNumber: string;
  division: string;
  district: string;
  thana: string;
  streetAddress: string;
  isDefault?: boolean;
}

export interface User {
  id: string;
  name: string;
  email: string;
  photoUrl: string;
  role: UserRole;
  phone?: string;
  address?: string;
  savedAddresses?: SavedAddress[];
  storeId?: string;
  storeName?: string;
  isActive: boolean;
  createdAt: string;
}

export interface UserDocument extends User {
  passwordHash: string;
  authProvider?: "local" | "google";
}

export interface GroceryStore {
  id: string;
  name: string;
  slug: string;
  tagline: string;
  location: string;
  deliveryEta: string;
  rating: number;
  managerId: string;
  managerName: string;
  isActive: boolean;
  coverImage: string;
}

export type GroceryCategory =
  | "Fresh Produce"
  | "Dairy & Eggs"
  | "Bakery & Grains"
  | "Meat & Seafood"
  | "Pantry Essentials"
  | "Beverages"
  | "Artisan Snacks";

export interface ProductReview {
  id: string;
  productId: string;
  userId: string;
  userName: string;
  userAvatar: string;
  rating: number;
  comment: string;
  createdAt: string;
  verifiedPurchase: boolean;
}

export interface GroceryProduct {
  id: string;
  name: string;
  category: GroceryCategory;
  description: string;
  image: string;
  storeId: string;
  storeName: string;
  unit: string;
  price: number;
  discountPrice?: number;
  stock: number;
  rating: number;
  reviewsCount: number;
  origin: string;
  shelfLife: string;
  organic: boolean;
  featured?: boolean;
  nutritionHighlight?: string;
  createdAt: string;
}

export type OrderStatus =
  | "Pending"
  | "Confirm"
  | "Processing"
  | "Ready for Delivery"
  | "Out for Delivery"
  | "Delivered"
  | "Cancel";

export type PaymentStatus = "Paid" | "Unpaid" | "Failed" | "Refunded";
export type PaymentMethod = "SSLCommerz" | "Stripe" | "Cash on Delivery";

export interface OrderItem {
  productId: string;
  name: string;
  image: string;
  unit: string;
  price: number;
  quantity: number;
  storeId: string;
  storeName: string;
}

export interface DeliveryAddress {
  customerName: string;
  contactNumber: string;
  deliveryAddress: string;
  division?: string;
  district?: string;
  thana?: string;
  streetAddress?: string;
  deliveryZone?: "inside_dhaka" | "outside_dhaka";
  deliverySlot?: string;
  note?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  storeId: string;
  storeName: string;
  items: OrderItem[];
  subtotal: number;
  discount: number;
  couponCode?: string;
  deliveryCharge: number;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  transactionId: string;
  deliveryInfo: DeliveryAddress;
  createdAt: string;
  updatedAt: string;
}

export interface Transaction {
  id: string;
  transactionId: string;
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  storeName: string;
  amount: number;
  method: PaymentMethod;
  paymentStatus: PaymentStatus;
  timestamp: string;
}

export interface Coupon {
  id: string;
  code: string;
  discountType: "percent" | "flat";
  value: number;
  minOrderAmount: number;
  expiresAt: string;
  usageLimit: number;
  usedCount: number;
  isActive: boolean;
}

export interface WishlistItem {
  id: string;
  userId: string;
  productId: string;
  createdAt: string;
}

export interface JwtUserPayload {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  storeId?: string;
  storeName?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: JwtUserPayload;
}
