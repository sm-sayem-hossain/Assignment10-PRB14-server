import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getCollections, type AiConfigDoc, type AiUsageDoc } from "../config/db";
import { env } from "../config/env";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { GroceryProduct } from "../types";
import { stripMongoId } from "../utils/helpers";

const router = Router();

export const AVAILABLE_AI_MODELS = [
  {
    id: "openai/gpt-oss-120b",
    label: "GPT-OSS 120B (Recommended)",
    provider: "groq" as const,
    note: "Best reasoning & grounded grocery lists",
  },
  {
    id: "qwen/qwen3.8-27b",
    label: "Qwen 3.8 27B",
    provider: "groq" as const,
    note: "Great Bangla / Banglish & English speed",
  },
  {
    id: "openai/gpt-oss-20b",
    label: "GPT-OSS 20B (Fast Fallback)",
    provider: "groq" as const,
    note: "Ultra-low latency backup model",
  },
  {
    id: "gemini-2.0-flash",
    label: "Gemini 2.0 Flash",
    provider: "gemini" as const,
    note: "Requires GEMINI_API_KEY in server env",
  },
];

interface ProviderSlot {
  id: string;
  label: string;
  provider: "groq" | "gemini";
  apiKey: string;
  maskedKey: string;
}

function maskApiKey(key: string): string {
  if (!key || key.length < 10) return "Not configured";
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

export function getConfiguredProviders(): ProviderSlot[] {
  const slots: ProviderSlot[] = [];

  if (env.groqApiKey1 && !env.groqApiKey1.startsWith("your_")) {
    slots.push({
      id: "groq-1",
      label: "Groq Primary Key",
      provider: "groq",
      apiKey: env.groqApiKey1,
      maskedKey: maskApiKey(env.groqApiKey1),
    });
  }

  if (env.groqApiKey2 && !env.groqApiKey2.startsWith("your_")) {
    slots.push({
      id: "groq-2",
      label: "Groq Backup Key",
      provider: "groq",
      apiKey: env.groqApiKey2,
      maskedKey: maskApiKey(env.groqApiKey2),
    });
  }

  if (env.geminiApiKey && !env.geminiApiKey.startsWith("your_")) {
    slots.push({
      id: "gemini-1",
      label: "Google Gemini Key",
      provider: "gemini",
      apiKey: env.geminiApiKey,
      maskedKey: maskApiKey(env.geminiApiKey),
    });
  }

  return slots;
}

export async function getOrInitAiConfig(): Promise<AiConfigDoc> {
  const { aiConfig } = await getCollections();
  const existing = await aiConfig.findOne({ id: "default" }, { projection: { _id: 0 } });
  const providers = getConfiguredProviders();
  const fallbackProviderId = providers[0]?.id ?? "groq-1";

  if (existing) {
    return stripMongoId<AiConfigDoc>(existing);
  }

  const initial: AiConfigDoc = {
    id: "default",
    activeProviderId: fallbackProviderId,
    activeModel: env.groqDefaultModel || "openai/gpt-oss-120b",
    autoFailover: true,
    updatedAt: new Date().toISOString(),
  };

  await aiConfig.updateOne({ id: "default" }, { $setOnInsert: initial }, { upsert: true });
  return initial;
}

export async function getAiManagerStatus() {
  const [config, { aiUsage }] = await Promise.all([
    getOrInitAiConfig(),
    getCollections(),
  ]);

  const providers = getConfiguredProviders();
  const usageDocs = await aiUsage.find({}, { projection: { _id: 0 } }).toArray();
  const usageMap = new Map(usageDocs.map((u) => [u.keyId, stripMongoId<AiUsageDoc>(u)]));
  const nowMs = Date.now();

  const items = providers.map((slot) => {
    const stats = usageMap.get(slot.id);
    const inCooldown = Boolean(
      stats?.cooldownUntil && new Date(stats.cooldownUntil).getTime() > nowMs
    );

    return {
      id: slot.id,
      label: slot.label,
      provider: slot.provider,
      maskedKey: slot.maskedKey,
      isActive: config.activeProviderId === slot.id,
      status: inCooldown
        ? "cooldown"
        : stats?.lastStatus === "error"
        ? "degraded"
        : "healthy",
      totalRequests: stats?.totalRequests ?? 0,
      successfulRequests: stats?.successfulRequests ?? 0,
      failedRequests: stats?.failedRequests ?? 0,
      rateLimitHits: stats?.rateLimitHits ?? 0,
      totalTokens: stats?.totalTokens ?? 0,
      lastModel: stats?.lastModel ?? null,
      lastError: stats?.lastError ?? null,
      lastUsedAt: stats?.lastUsedAt ?? null,
      cooldownUntil: inCooldown ? stats?.cooldownUntil ?? null : null,
    };
  });

  return {
    config,
    availableModels: AVAILABLE_AI_MODELS,
    providers: items,
  };
}

async function recordUsage(params: {
  slot: ProviderSlot;
  model: string;
  ok: boolean;
  rateLimited?: boolean;
  tokens?: number;
  error?: string | null;
}) {
  const { aiUsage } = await getCollections();
  const nowIso = new Date().toISOString();
  const cooldownUntil =
    !params.ok && params.rateLimited
      ? new Date(Date.now() + 5 * 60 * 1000).toISOString()
      : null;

  await aiUsage.updateOne(
    { keyId: params.slot.id },
    {
      $setOnInsert: {
        keyId: params.slot.id,
        label: params.slot.label,
        provider: params.slot.provider,
      },
      $inc: {
        totalRequests: 1,
        successfulRequests: params.ok ? 1 : 0,
        failedRequests: params.ok ? 0 : 1,
        rateLimitHits: params.rateLimited ? 1 : 0,
        totalTokens: params.tokens ?? 0,
      },
      $set: {
        lastModel: params.model,
        lastStatus: params.ok ? "ok" : params.rateLimited ? "rate_limited" : "error",
        lastError: params.ok ? null : params.error ?? "Request failed",
        lastUsedAt: nowIso,
        ...(cooldownUntil ? { cooldownUntil } : params.ok ? { cooldownUntil: null } : {}),
      },
    },
    { upsert: true }
  );
}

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
    const sameCategory = inStock.filter((p) =>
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

  const tokens = q.split(/\s+/).filter((t) => t.length > 3);
  const matched = inStock.filter((p) => {
    const haystack = `${p.name} ${p.category} ${p.description} ${p.storeName}`.toLowerCase();
    return tokens.some((token) => haystack.includes(token));
  });

  const picks = (matched.length > 0 ? matched : inStock).slice(0, 3);
  return {
    reply:
      matched.length > 0
        ? `I found ${matched.length} matching in-stock items. My top picks are ${picks
            .map((p) => `${p.name} (${p.unit})`)
            .join(", ")}.`
        : `Here are top-rated in-stock picks from GreenBasket today: ${picks
            .map((p) => `${p.name} (${p.unit})`)
            .join(", ")}.`,
    suggestedProductIds: picks.map((p) => p.id),
  };
}

function parseAiJson(rawText: string): { reply: string; suggestedProductIds: string[] } {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned) as {
      reply?: string;
      suggestedProductIds?: unknown;
    };
    const ids = Array.isArray(parsed.suggestedProductIds)
      ? parsed.suggestedProductIds.filter((id): id is string => typeof id === "string")
      : [];
    return {
      reply: parsed.reply?.trim() || cleaned,
      suggestedProductIds: ids,
    };
  } catch {
    return {
      reply: cleaned,
      suggestedProductIds: [],
    };
  }
}

async function callGroqSlot(params: {
  slot: ProviderSlot;
  model: string;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant" | "model"; text: string }>;
  userMessage: string;
}): Promise<{ reply: string; suggestedProductIds: string[]; tokens: number }> {
  const messages = [
    { role: "system", content: params.systemPrompt },
    ...params.history.map((item) => ({
      role: item.role === "user" ? "user" : "assistant",
      content: item.text,
    })),
    { role: "user", content: params.userMessage },
  ];

  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.slot.apiKey}`,
    },
    body: JSON.stringify({
      model: params.model,
      messages,
      temperature: 0.4,
      max_tokens: 600,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const err = new Error(`Groq ${response.status}: ${errText.slice(0, 180)}`) as Error & {
      status?: number;
    };
    err.status = response.status;
    throw err;
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { total_tokens?: number };
  };

  const rawText = data.choices?.[0]?.message?.content?.trim();
  if (!rawText) {
    throw new Error("Empty response from Groq API");
  }

  const parsed = parseAiJson(rawText);
  return {
    ...parsed,
    tokens: data.usage?.total_tokens ?? 0,
  };
}

async function callGeminiSlot(params: {
  slot: ProviderSlot;
  model: string;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant" | "model"; text: string }>;
  userMessage: string;
}): Promise<{ reply: string; suggestedProductIds: string[]; tokens: number }> {
  const modelName = params.model.startsWith("gemini") ? params.model : "gemini-2.0-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(params.slot.apiKey)}`;

  const contents = [
    ...params.history.map((item) => ({
      role: item.role === "user" ? "user" : "model",
      parts: [{ text: item.text }],
    })),
    { role: "user", parts: [{ text: params.userMessage }] },
  ];

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: params.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 600,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const err = new Error(`Gemini ${response.status}: ${errText.slice(0, 180)}`) as Error & {
      status?: number;
    };
    err.status = response.status;
    throw err;
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: { totalTokenCount?: number };
  };

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!rawText) {
    throw new Error("Empty response from Gemini API");
  }

  const parsed = parseAiJson(rawText);
  return {
    ...parsed,
    tokens: data.usageMetadata?.totalTokenCount ?? 0,
  };
}

export async function testAiProvider(providerId?: string) {
  const config = await getOrInitAiConfig();
  const providers = getConfiguredProviders();
  const slot =
    providers.find((p) => p.id === (providerId || config.activeProviderId)) ??
    providers[0];

  if (!slot) {
    return { ok: false, error: "No AI API keys are configured in server env." };
  }

  const model =
    slot.provider === "groq"
      ? config.activeModel.startsWith("gemini")
        ? "openai/gpt-oss-120b"
        : config.activeModel
      : "gemini-2.0-flash";

  const startedAt = Date.now();
  try {
    const res =
      slot.provider === "groq"
        ? await callGroqSlot({
            slot,
            model,
            systemPrompt: 'Respond with strict JSON: {"reply":"ok","suggestedProductIds":[]}',
            history: [],
            userMessage: "ping",
          })
        : await callGeminiSlot({
            slot,
            model,
            systemPrompt: 'Respond with strict JSON: {"reply":"ok","suggestedProductIds":[]}',
            history: [],
            userMessage: "ping",
          });

    const latencyMs = Date.now() - startedAt;
    await recordUsage({ slot, model, ok: true, tokens: res.tokens });
    return {
      ok: true,
      providerId: slot.id,
      label: slot.label,
      model,
      latencyMs,
      tokens: res.tokens,
    };
  } catch (error) {
    const status = (error as { status?: number }).status;
    const msg = (error as Error).message || "Provider test failed";
    await recordUsage({
      slot,
      model,
      ok: false,
      rateLimited: status === 429,
      error: msg,
    });
    return {
      ok: false,
      providerId: slot.id,
      label: slot.label,
      model,
      error: msg,
      rateLimited: status === 429,
    };
  }
}

router.post(
  "/chat",
  validateBody(chatSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof chatSchema>;
    const userMessage = (body.message ?? body.prompt ?? "").trim();

    const [{ products, aiUsage }, config] = await Promise.all([
      getCollections(),
      getOrInitAiConfig(),
    ]);

    const rawCatalog = await products.find({}, { projection: { _id: 0 } }).toArray();
    const catalog: GroceryProduct[] = rawCatalog.map((item) => stripMongoId<GroceryProduct>(item));
    const catalogMap = new Map(catalog.map((p) => [p.id, p]));
    const inStockCatalog = catalog.filter((p) => p.stock > 0);

    const configured = getConfiguredProviders();
    const usageDocs = await aiUsage.find({}, { projection: { _id: 0 } }).toArray();
    const usageMap = new Map(usageDocs.map((u) => [u.keyId, stripMongoId<AiUsageDoc>(u)]));
    const nowMs = Date.now();

    // Order candidates: active slot first, then healthy backups, then cooldown slots if needed
    const primary = configured.find((s) => s.id === config.activeProviderId);
    const others = configured.filter((s) => s.id !== config.activeProviderId);

    const candidates: ProviderSlot[] = [];
    if (primary) candidates.push(primary);
    if (config.autoFailover) {
      const healthyOthers = others.filter((s) => {
        const cd = usageMap.get(s.id)?.cooldownUntil;
        return !cd || new Date(cd).getTime() <= nowMs;
      });
      const cooldownOthers = others.filter((s) => {
        const cd = usageMap.get(s.id)?.cooldownUntil;
        return Boolean(cd && new Date(cd).getTime() > nowMs);
      });
      candidates.push(...healthyOthers, ...cooldownOthers);
    }

    const systemPrompt = [
      "You are GreenBasket's smart grocery shopping assistant.",
      "Use ONLY the live store catalog below when recommending specific products.",
      "Help customers with weekly shopping lists, meal-based grocery plans, unit/quantity explanations, general grocery advice, and in-stock alternatives for out-of-stock items.",
      "If the user writes in Bangla or Banglish, reply cleanly in the same language (still plain text, zero emojis).",
      'Return strict JSON ONLY with keys: "reply" (string, concise and helpful, zero emojis) and "suggestedProductIds" (array of up to 4 matching IN-STOCK product IDs from the catalog).',
      "",
      buildCatalogSummary(catalog),
    ].join("\n");

    let replyText = "";
    let matchedIds: string[] = [];
    let usedMeta: {
      providerId: string;
      label: string;
      provider: string;
      model: string;
      switchedFrom?: string;
    } | null = null;
    let source: "groq" | "gemini" | "catalog-fallback" = "catalog-fallback";
    let switchedFrom: string | undefined;

    for (const slot of candidates) {
      const modelToUse =
        slot.provider === "groq"
          ? config.activeModel.startsWith("gemini")
            ? "openai/gpt-oss-120b"
            : config.activeModel
          : "gemini-2.0-flash";

      try {
        const aiResult =
          slot.provider === "groq"
            ? await callGroqSlot({
                slot,
                model: modelToUse,
                systemPrompt,
                history: body.history,
                userMessage,
              })
            : await callGeminiSlot({
                slot,
                model: modelToUse,
                systemPrompt,
                history: body.history,
                userMessage,
              });

        await recordUsage({
          slot,
          model: modelToUse,
          ok: true,
          tokens: aiResult.tokens,
        });

        replyText = aiResult.reply;
        matchedIds = aiResult.suggestedProductIds;
        source = slot.provider;
        usedMeta = {
          providerId: slot.id,
          label: slot.label,
          provider: slot.provider,
          model: modelToUse,
          ...(switchedFrom ? { switchedFrom } : {}),
        };
        break;
      } catch (error) {
        const status = (error as { status?: number }).status;
        const msg = (error as Error).message || "Provider failed";
        await recordUsage({
          slot,
          model: modelToUse,
          ok: false,
          rateLimited: status === 429,
          error: msg,
        });
        if (!switchedFrom) switchedFrom = slot.id;
      }
    }

    if (!usedMeta) {
      const fallback = buildFallbackReply(userMessage, catalog);
      replyText = fallback.reply;
      matchedIds = fallback.suggestedProductIds;
    }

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
      meta: usedMeta ?? {
        providerId: "fallback",
        label: "Catalog Fallback",
        provider: "local",
        model: "catalog-search",
      },
      reply: replyText,
      suggestedProductIds: validSuggestions.map((p) => p.id),
      suggestions: validSuggestions,
    });
  })
);

export default router;
