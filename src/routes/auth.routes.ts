import { Router, type Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getCollections } from "../config/db";
import { authenticate, signAuthToken } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, GroceryStore, UserDocument } from "../types";
import { AppError } from "../utils/AppError";
import { generateId, sanitizeUser, slugify, stripMongoId } from "../utils/helpers";

const router = Router();

const DEFAULT_AVATAR =
  "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=300&auto=format&fit=crop&q=80";
const DEFAULT_STORE_COVER =
  "https://images.unsplash.com/photo-1542838132-92c53300491e?w=1200&auto=format&fit=crop&q=80";

const passwordSchema = z
  .string()
  .min(6, "Password must be at least 6 characters long")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter");

const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  email: z.string().trim().email("Please provide a valid email address"),
  password: passwordSchema,
  photoUrl: z.string().trim().optional().default(""),
  role: z.enum(["customer", "manager"]).optional().default("customer"),
  storeName: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  address: z.string().trim().optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email("Please provide a valid email address"),
  password: z.string().min(1, "Password is required"),
});

const googleAuthSchema = z.object({
  email: z.string().trim().email("Please provide a valid email address"),
  name: z.string().trim().min(1, "Name is required"),
  photoUrl: z.string().trim().optional().default(""),
  role: z.enum(["customer", "manager"]).optional(),
  preferredRole: z.enum(["customer", "manager"]).optional(),
  storeName: z.string().trim().optional(),
});

const savedAddressSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1).max(30),
  recipientName: z.string().trim().min(2).max(80),
  contactNumber: z.string().trim().min(6).max(25),
  division: z.string().trim().min(2),
  district: z.string().trim().min(2),
  thana: z.string().trim().min(2),
  streetAddress: z.string().trim().min(3).max(220),
  isDefault: z.boolean().optional(),
});

const profileUpdateSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
  phone: z.string().trim().optional(),
  address: z.string().trim().optional(),
  savedAddresses: z
    .array(savedAddressSchema)
    .max(3, "You can save up to 3 delivery addresses")
    .optional(),
  photoUrl: z.string().trim().optional(),
  storeName: z.string().trim().min(2, "Store name must be at least 2 characters").optional(),
});

function buildJwtPayload(user: UserDocument) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    storeId: user.storeId,
    storeName: user.storeName,
  };
}

async function createStoreForManager(params: {
  managerId: string;
  managerName: string;
  requestedStoreName?: string;
}): Promise<GroceryStore> {
  const { stores } = await getCollections();
  const baseName = params.requestedStoreName?.trim() || `${params.managerName}'s Market`;
  const baseSlug = slugify(baseName) || `store-${Date.now()}`;
  const existingSlug = await stores.findOne({ slug: baseSlug });
  const slug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

  const store: GroceryStore = {
    id: generateId("store"),
    name: baseName,
    slug,
    tagline: "Fresh neighborhood groceries & artisan essentials",
    location: "Dhaka, Bangladesh",
    deliveryEta: "40-50 min",
    rating: 4.8,
    managerId: params.managerId,
    managerName: params.managerName,
    isActive: true,
    coverImage: DEFAULT_STORE_COVER,
  };

  await stores.insertOne(store);
  return store;
}

router.post(
  "/register",
  validateBody(registerSchema),
  asyncHandler(async (req, res: Response) => {
    const { name, email, password, photoUrl, role, storeName, phone, address } = req.body;
    const normalizedEmail = email.toLowerCase();

    const { users } = await getCollections();
    const existing = await users.findOne({ email: normalizedEmail });
    if (existing) {
      throw new AppError("An account with this email already exists", 409);
    }

    const userId = generateId(role === "manager" ? "user-mgr" : "user-cust");
    const passwordHash = await bcrypt.hash(password, 10);

    let assignedStoreId: string | undefined;
    let assignedStoreName: string | undefined;

    if (role === "manager") {
      const store = await createStoreForManager({
        managerId: userId,
        managerName: name,
        requestedStoreName: storeName,
      });
      assignedStoreId = store.id;
      assignedStoreName = store.name;
    }

    const newUser: UserDocument = {
      id: userId,
      name,
      email: normalizedEmail,
      photoUrl: photoUrl || DEFAULT_AVATAR,
      role,
      phone: phone || "",
      address: address || "",
      ...(assignedStoreId ? { storeId: assignedStoreId, storeName: assignedStoreName } : {}),
      isActive: true,
      createdAt: new Date().toISOString(),
      passwordHash,
      authProvider: "local",
    };

    await users.insertOne(newUser);
    const token = signAuthToken(buildJwtPayload(newUser));

    res.status(201).json({
      success: true,
      message: "Registration successful",
      user: sanitizeUser(newUser),
      token,
    });
  })
);

router.post(
  "/login",
  validateBody(loginSchema),
  asyncHandler(async (req, res: Response) => {
    const { email, password } = req.body;
    const normalizedEmail = email.toLowerCase();

    const { users, stores } = await getCollections();
    const user = await users.findOne({ email: normalizedEmail });
    if (!user) {
      throw new AppError("Invalid email or password", 401);
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      throw new AppError("Invalid email or password", 401);
    }

    if (!user.isActive) {
      throw new AppError(
        user.role === "manager"
          ? "Store manager account is deactivated. Please contact the administrator."
          : "This account has been deactivated.",
        403
      );
    }

    if (user.role === "manager" && user.storeId) {
      const store = await stores.findOne({ id: user.storeId });
      if (store && !store.isActive) {
        throw new AppError("Your assigned store is currently deactivated.", 403);
      }
    }

    const token = signAuthToken(buildJwtPayload(user));

    res.json({
      success: true,
      message: "Login successful",
      user: sanitizeUser(user),
      token,
    });
  })
);

router.post(
  "/google",
  validateBody(googleAuthSchema),
  asyncHandler(async (req, res: Response) => {
    const { email, name, photoUrl, role, preferredRole, storeName } = req.body;
    const normalizedEmail = email.toLowerCase();
    const targetRole = role ?? preferredRole ?? "customer";

    const { users } = await getCollections();
    const foundUser = await users.findOne({ email: normalizedEmail });
    let user: UserDocument;

    if (foundUser) {
      if (!foundUser.isActive) {
        throw new AppError(
          "Your account is deactivated. Please contact the administrator.",
          403
        );
      }

      const updates: Partial<UserDocument> = {};
      if (name && name !== foundUser.name) updates.name = name;
      if (photoUrl && photoUrl !== foundUser.photoUrl) updates.photoUrl = photoUrl;

      if (Object.keys(updates).length > 0) {
        await users.updateOne({ id: foundUser.id }, { $set: updates });
        user = { ...foundUser, ...updates };
      } else {
        user = foundUser;
      }
    } else {
      const userId = generateId(targetRole === "manager" ? "user-mgr" : "user-cust");
      const randomSecretHash = await bcrypt.hash(generateId("google-oauth"), 10);

      let assignedStoreId: string | undefined;
      let assignedStoreName: string | undefined;

      if (targetRole === "manager") {
        const store = await createStoreForManager({
          managerId: userId,
          managerName: name,
          requestedStoreName: storeName,
        });
        assignedStoreId = store.id;
        assignedStoreName = store.name;
      }

      const newUser: UserDocument = {
        id: userId,
        name,
        email: normalizedEmail,
        photoUrl: photoUrl || DEFAULT_AVATAR,
        role: targetRole,
        phone: "",
        address: "",
        ...(assignedStoreId ? { storeId: assignedStoreId, storeName: assignedStoreName } : {}),
        isActive: true,
        createdAt: new Date().toISOString(),
        passwordHash: randomSecretHash,
        authProvider: "google",
      };

      await users.insertOne(newUser);
      user = newUser;
    }

    const token = signAuthToken(buildJwtPayload(user));

    res.json({
      success: true,
      message: "Google authentication successful",
      user: sanitizeUser(user),
      token,
    });
  })
);

router.get(
  "/me",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { users, stores } = await getCollections();
    const user = await users.findOne({ id: req.user!.id });
    if (!user) {
      throw new AppError("User not found", 404);
    }

    let store: GroceryStore | null = null;
    if (user.storeId) {
      const foundStore = await stores.findOne({ id: user.storeId });
      if (foundStore) {
        store = stripMongoId(foundStore);
      }
    }

    res.json({
      success: true,
      user: sanitizeUser(user),
      ...(store ? { store } : {}),
    });
  })
);

router.patch(
  "/profile",
  authenticate,
  validateBody(profileUpdateSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const updates = req.body as z.infer<typeof profileUpdateSchema>;
    const { users, stores, products } = await getCollections();

    const currentUser = await users.findOne({ id: req.user!.id });
    if (!currentUser) {
      throw new AppError("User not found", 404);
    }

    const userUpdates: Partial<UserDocument> = {};
    if (updates.name !== undefined) userUpdates.name = updates.name;
    if (updates.phone !== undefined) userUpdates.phone = updates.phone;
    if (updates.address !== undefined) userUpdates.address = updates.address;
    if (updates.savedAddresses !== undefined) {
      const normalized = updates.savedAddresses.slice(0, 3);
      if (normalized.length > 0 && !normalized.some((a) => a.isDefault)) {
        normalized[0] = { ...normalized[0], isDefault: true };
      }
      userUpdates.savedAddresses = normalized;
      const defaultAddr = normalized.find((a) => a.isDefault) ?? normalized[0];
      if (defaultAddr) {
        userUpdates.address = `${defaultAddr.streetAddress}, ${defaultAddr.thana}, ${defaultAddr.district}`;
        if (!updates.phone && !currentUser.phone) {
          userUpdates.phone = defaultAddr.contactNumber;
        }
      }
    }
    if (updates.photoUrl !== undefined) userUpdates.photoUrl = updates.photoUrl;

    if (updates.storeName !== undefined && currentUser.role === "manager" && currentUser.storeId) {
      userUpdates.storeName = updates.storeName;
      await Promise.all([
        stores.updateOne(
          { id: currentUser.storeId },
          {
            $set: {
              name: updates.storeName,
              slug: slugify(updates.storeName),
              ...(updates.name ? { managerName: updates.name } : {}),
            },
          }
        ),
        products.updateMany(
          { storeId: currentUser.storeId },
          { $set: { storeName: updates.storeName } }
        ),
      ]);
    } else if (updates.name && currentUser.role === "manager" && currentUser.storeId) {
      await stores.updateOne(
        { id: currentUser.storeId },
        { $set: { managerName: updates.name } }
      );
    }

    if (Object.keys(userUpdates).length > 0) {
      await users.updateOne({ id: currentUser.id }, { $set: userUpdates });
    }

    const updatedUser = await users.findOne({ id: currentUser.id });
    const token = signAuthToken(buildJwtPayload(updatedUser!));

    res.json({
      success: true,
      message: "Profile updated successfully",
      user: sanitizeUser(updatedUser!),
      token,
    });
  })
);

export default router;
