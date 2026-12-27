import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections } from "../config/db";
import { env } from "../config/env";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { GroceryProduct } from "../types";
import { stripMongoId } from "../utils/helpers";

const router = Router();

const chatSchema = z
  .object({
    message: z.string().trim().min(1).max(1500).optional(),
    prompt: z.string().trim().min(1).max(1500).optional(),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant", "model"]),
          text: z.string().trim().min(1).max(1500),
        })
      )
      .max(12)
      .optional()
      .default([]),
  })
  .refine((data) => Boolean(data.message || data.prompt), {
    message: "Please provide a message for the grocery assistant",
  });

function buildCatalogSummary(products: GroceryProduct[]): string {
  const inStockLines: string[] = [];
  const outOfStockLines: string[] = [];

  for (const p of products) {
    const effectivePrice =
      p.discountPrice && p.discountPrice > 0 ? p.discountPrice : p.price;
    const line = `- ID: ${p.id} | Name: ${p.name} | Category: ${p.category} | Store: ${p.storeName} | Unit: ${p.unit} | Price: ${effectivePrice} BDT (Regular: ${p.price} BDT) | Stock: ${p.stock} | Organic: ${p.organic ? "Yes" : "No"}`;
    if (p.stock > 0) {
      inStockLines.push(line);
    } else {
      outOfStockLines.push(line);
    }
  }

  return [
    "IN-STOCK CATALOG PRODUCTS:",
    inStockLines.join("\n") || "None",
    "",
    "OUT-OF-STOCK CATALOG PRODUCTS (suggest in-stock alternatives if asked):",
    outOfStockLines.join("\n") || "None",
  ].join("\n");
}

function buildFallbackReply(
  queryText: string,
  catalog: GroceryProduct[]
): { reply: string; suggestedProductIds: string[] } {
  const q = queryText.toLowerCase();
  const inStock = catalog.filter((p) => p.stock > 0);
  const outOfStock = catalog.filter((p) => p.stock === 0);

  const mentionedOutOfStock = outOfStock.find((p) =>
    p.name
      .toLowerCase()
      .split(/\s+/)
      .some((word) => word.length > 3 && q.includes(word))
  );

  if (mentionedOutOfStock || q.includes("alternative") || q.includes("unavailable")) {
    const sameCategory = inStock.filter(
      (p) =>
        mentionedOutOfStock
          ? p.category === mentionedOutOfStock.category
          : p.category === "Fresh Produce"
    );
    const picks = (sameCategory.length > 0 ? sameCategory : inStock).slice(0, 3);
    const prefix = mentionedOutOfStock
      ? `${mentionedOutOfStock.name} is currently out of stock. `
      : "For out-of-stock produce, ";
    return {
      reply: `${prefix}here are fresh in-stock alternatives available right now: ${picks
        .map((p) => `${p.name} (${p.unit})`)
        .join(", ")}.`,
      suggestedProductIds: picks.map((p) => p.id),
    };
  }

  if (q.includes("unit") || q.includes("weight") || q.includes("quantity")) {
    const picks = inStock.slice(0, 3);
    return {
      reply:
        "GreenBasket lists exact pack sizes on each item: leafy greens (250g) serve 2-3 salads, avocados (500g) include 3 medium fruits, dairy bottles are 1 Litre (about 4 glasses), and heritage eggs come in 12-piece cartons.",
      suggestedProductIds: picks.map((p) => p.id),
    };
  }

  if (q.includes("week") || q.includes("list") || q.includes("essential")) {
    const categories = [
      "Fresh Produce",
      "Dairy & Eggs",
      "Bakery & Grains",
      "Pantry Essentials",
    ];
    const picks = categories
      .map((cat) => inStock.find((p) => p.category === cat))
      .filter((p): p is GroceryProduct => Boolean(p))
      .slice(0, 4);

    return {
      reply: `Here is a balanced weekly grocery list across produce, dairy, grains, and pantry staples: ${picks
        .map((p) => `${p.name} (${p.unit})`)
        .join(", ")}.`,
      suggestedProductIds: picks.map((p) => p.id),
    };
  }

  const tokens = q.split(/\s+/).filter((t) => t.length > 3);
  const matched = inStock.filter((p) => {
    const haystack = `${p.name} ${p.category} ${p.description} ${p.storeName}`.toLowerCase();
    return tokens.some((token) => haystack.includes(token));
  });

  const picks = (matched.length > 0 ? matched : inStock).slice(0, 3);
  return {
    reply:
      matched.length > 0
        ? `I found ${matched.length} matching in-stock items in our catalog. My top picks for you are ${picks
            .map((p) => `${p.name} (${p.unit})`)
            .join(", ")}.`
        : `Here are top-rated in-stock picks from GreenBasket today: ${picks
            .map((p) => `${p.name} (${p.unit})`)
            .join(", ")}.`,
    suggestedProductIds: picks.map((p) => p.id),
  };
}

async function callGeminiModel(params: {
  model: string;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant" | "model"; text: string }>;
  userMessage: string;
}): Promise<{ reply: string; suggestedProductIds: string[] }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${params.model}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

  const contents = [
    ...params.history.map((item) => ({
      role: item.role === "user" ? "user" : "model",
      parts: [{ text: item.text }],
    })),
    {
      role: "user",
      parts: [{ text: params.userMessage }],
    },
  ];

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: params.systemPrompt }],
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 600,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const err = new Error(`Gemini API returned ${response.status}: ${errorText}`) as Error & {
      status?: number;
    };
    err.status = response.status;
    throw err;
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!rawText) {
    throw new Error("Empty response from Gemini API");
  }

  try {
    const parsed = JSON.parse(rawText) as {
      reply?: string;
      suggestedProductIds?: unknown;
    };
    const ids = Array.isArray(parsed.suggestedProductIds)
      ? parsed.suggestedProductIds.filter((id): id is string => typeof id === "string")
      : [];

    return {
      reply: parsed.reply?.trim() || rawText,
      suggestedProductIds: ids,
    };
  } catch {
    return {
      reply: rawText,
      suggestedProductIds: [],
    };
  }
}

router.post(
  "/chat",
  validateBody(chatSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof chatSchema>;
    const userMessage = (body.message ?? body.prompt ?? "").trim();

    const { products } = await getCollections();
    const rawCatalog = await products.find({}, { projection: { _id: 0 } }).toArray();
    const catalog: GroceryProduct[] = rawCatalog.map((item) => stripMongoId<GroceryProduct>(item));

    const catalogMap = new Map(catalog.map((p) => [p.id, p]));
    const inStockCatalog = catalog.filter((p) => p.stock > 0);

    const hasApiKey =
      Boolean(env.geminiApiKey) && !env.geminiApiKey.startsWith("your_");

    let replyText = "";
    let matchedIds: string[] = [];
    let source: "gemini" | "catalog-fallback" = "catalog-fallback";
    let warning: string | undefined;

    if (hasApiKey) {
      const systemPrompt = [
        "You are GreenBasket's smart grocery shopping assistant.",
        "Use ONLY the live store catalog below when recommending specific products.",
        "Help customers with weekly shopping lists, meal-based grocery plans, unit/quantity explanations, general grocery advice, and in-stock alternatives for out-of-stock items.",
        "Return strict JSON with keys: \"reply\" (string, concise and helpful, plain text with zero emojis) and \"suggestedProductIds\" (array of up to 4 matching IN-STOCK product IDs from the catalog).",
        "",
        buildCatalogSummary(catalog),
      ].join("\n");

      const models = ["gemini-2.0-flash", "gemini-1.5-flash"];
      for (const model of models) {
        try {
          const aiResult = await callGeminiModel({
            model,
            systemPrompt,
            history: body.history,
            userMessage,
          });
          replyText = aiResult.reply;
          matchedIds = aiResult.suggestedProductIds;
          source = "gemini";
          break;
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (status === 429) {
            warning = "AI rate limit reached; served catalog-grounded fallback.";
            break;
          }
          if (model === models[models.length - 1]) {
            warning = "AI service temporarily unavailable; served catalog-grounded fallback.";
          }
        }
      }
    } else {
      warning = "GEMINI_API_KEY is not configured; served catalog-grounded fallback.";
    }

    if (source !== "gemini") {
      const fallback = buildFallbackReply(userMessage, catalog);
      replyText = fallback.reply;
      matchedIds = fallback.suggestedProductIds;
    }

    // Ensure returned product IDs exist and are in stock
    const validSuggestions = matchedIds
      .map((id) => catalogMap.get(id))
      .filter((p): p is GroceryProduct => Boolean(p && p.stock > 0))
      .slice(0, 4);

    if (validSuggestions.length === 0 && inStockCatalog.length > 0) {
      const fallback = buildFallbackReply(userMessage, catalog);
      for (const id of fallback.suggestedProductIds) {
        const prod = catalogMap.get(id);
        if (prod && prod.stock > 0 && validSuggestions.length < 3) {
          validSuggestions.push(prod);
        }
      }
    }

    res.json({
      success: true,
      source,
      reply: replyText,
      suggestedProductIds: validSuggestions.map((p) => p.id),
      suggestions: validSuggestions,
      ...(warning ? { notice: warning } : {}),
    });
  })
);

export default router;
