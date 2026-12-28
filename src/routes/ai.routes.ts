import { Router, type Response } from "express";
import { z } from "zod";
import {
  getCollections,
  type AiConfigDoc,
  type AiUsageDoc,
  type GroqRateLimitInfo,
} from "../config/db";
import { env } from "../config/env";
import { optionalAuthenticate } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";
import { validateBody } from "../middleware/validate";
import type { AuthenticatedRequest, GroceryProduct } from "../types";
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
];

interface ProviderSlot {
  id: string;
  label: string;
  provider: "groq";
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

  return slots;
}

export async function getOrInitAiConfig(): Promise<AiConfigDoc> {
  const { aiConfig } = await getCollections();
  const existing = await aiConfig.findOne({ id: "default" }, { projection: { _id: 0 } });
  const providers = getConfiguredProviders();
  const fallbackProviderId = providers[0]?.id ?? "groq-1";

  if (existing) {
    const config = stripMongoId<AiConfigDoc>(existing);
    if (!AVAILABLE_AI_MODELS.some((m) => m.id === config.activeModel)) {
      config.activeModel = env.groqDefaultModel || "openai/gpt-oss-120b";
      config.updatedAt = new Date().toISOString();
      await aiConfig.updateOne(
        { id: "default" },
        { $set: { activeModel: config.activeModel, updatedAt: config.updatedAt } }
      );
    }
    return config;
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
      rateLimits: stats?.rateLimits ?? null,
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
  rateLimits?: GroqRateLimitInfo | null;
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
        ...(params.rateLimits ? { rateLimits: params.rateLimits } : {}),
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

const BANGLISH_SYNONYMS: Record<string, string[]> = {
  dudh: ["milk", "dairy", "uht", "powder"],
  duudh: ["milk", "dairy"],
  tel: ["oil", "mustard", "soybean", "olive", "sunflower", "coconut", "rice bran"],
  tail: ["oil"],
  dim: ["egg", "eggs"],
  chal: ["rice", "basmati", "chinigura", "miniket", "nazirshail"],
  chaul: ["rice"],
  dal: ["dal", "lentil", "masoor", "moong", "chana", "chickpea"],
  ata: ["atta", "flour", "wheat"],
  atta: ["atta", "flour", "wheat"],
  moyda: ["maida", "flour"],
  peyaj: ["onion"],
  peaj: ["onion"],
  alu: ["potato"],
  roshun: ["garlic"],
  ada: ["ginger"],
  morich: ["chili", "pepper"],
  shosha: ["cucumber"],
  gajor: ["carrot"],
  begun: ["eggplant"],
  kola: ["banana"],
  aam: ["mango"],
  apel: ["apple"],
  angur: ["grape"],
  komola: ["orange", "malta"],
  tormuj: ["watermelon"],
  mach: ["fish", "hilsa", "rui", "katla", "prawn", "sea bass", "tilapia", "salmon"],
  maach: ["fish", "hilsa", "rui", "katla"],
  ilish: ["hilsa", "ilish"],
  chingri: ["prawn", "prawns"],
  murgi: ["chicken", "broiler", "sonali"],
  goru: ["beef"],
  khashi: ["mutton"],
  mangsho: ["chicken", "beef", "mutton"],
  modhu: ["honey"],
  cha: ["tea"],
  kofi: ["coffee"],
  pani: ["water"],
  doi: ["yogurt", "doi"],
  ghee: ["ghee"],
  makhan: ["butter"],
  ponir: ["paneer", "cheese"],
  chini: ["sugar", "jaggery", "gur"],
  gur: ["jaggery", "gur"],
  lobon: ["salt"],
  holud: ["turmeric"],
  jira: ["cumin"],
  moshla: ["masala", "spice", "turmeric", "cumin", "cardamom", "cinnamon"],
  masala: ["masala", "spice"],
  biryani: ["basmati", "chinigura", "biryani", "ghee", "mustard oil", "beef", "chicken", "mutton", "masala"],
  polao: ["chinigura", "polao", "ghee", "cardamom", "cinnamon"],
  kacchi: ["basmati", "mutton", "ghee", "biryani", "cardamom"],
  ruti: ["atta", "flour", "bread", "tortilla"],
  pauruti: ["bread", "loaf"],
  nasta: ["biscuit", "chips", "nuts", "almond", "cashew", "chanachur", "oats", "bread", "egg"],
  snack: ["biscuit", "chips", "nuts", "almond", "chocolate", "chanachur", "cracker"],
  breakfast: ["egg", "milk", "bread", "oats", "honey", "butter", "banana", "tea", "coffee"],
  dinner: ["rice", "chicken", "beef", "fish", "tomato", "onion", "oil", "masala"],
  lunch: ["rice", "dal", "chicken", "fish", "vegetable", "onion", "oil"],
  weekly: ["rice", "oil", "egg", "milk", "onion", "potato", "tomato", "dal", "tea", "sugar", "salt", "chicken"],
  healthy: ["organic", "spinach", "avocado", "oats", "honey", "almond", "green tea", "yogurt", "chia", "blueberry"],
  offer: ["discount", "sale"],
  discount: ["discount", "sale"],
  kom: ["cheap", "low"],
};

function expandSearchTerms(rawText: string): string[] {
  const cleaned = rawText.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const rawTokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  const terms = new Set<string>(rawTokens);

  for (const token of rawTokens) {
    const mapped = BANGLISH_SYNONYMS[token];
    if (mapped) {
      for (const word of mapped) terms.add(word);
    }
  }
  return Array.from(terms);
}

function extractMaxBudget(text: string): number | null {
  const lower = text.toLowerCase();
  const patterns = [
    /(?:under|below|within|less than|max|upto|up to|<)\s*(?:bdt|tk|taka|৳)?\s*(\d{2,5})/i,
    /(\d{2,5})\s*(?:bdt|tk|taka|৳)?\s*(?:er moddhe|takar moddhe|moddhe|under|or less|max)/i,
  ];
  for (const re of patterns) {
    const m = lower.match(re);
    if (m && m[1]) {
      const val = Number(m[1]);
      if (val >= 20 && val <= 50000) return val;
    }
  }
  return null;
}

function selectRelevantProducts(
  queryText: string,
  history: Array<{ role: string; text: string }>,
  catalog: GroceryProduct[],
  maxItems = 24
): GroceryProduct[] {
  const recentContext = [
    ...history.slice(-2).map((h) => h.text),
    queryText,
  ].join(" ");
  const terms = expandSearchTerms(recentContext);
  const queryTerms = expandSearchTerms(queryText);
  const maxBudget = extractMaxBudget(queryText);
  const wantsDiscount = /offer|discount|deal|save|kom dam|cheap|sale/.test(
    queryText.toLowerCase()
  );

  const scored = catalog.map((p) => {
    const nameL = p.name.toLowerCase();
    const catL = p.category.toLowerCase();
    const descL = p.description.toLowerCase();
    const storeL = p.storeName.toLowerCase();
    const effectivePrice =
      p.discountPrice && p.discountPrice > 0 ? p.discountPrice : p.price;

    let score = 0;
    for (const term of queryTerms) {
      if (term.length < 2) continue;
      if (nameL.includes(term)) score += 12;
      else if (catL.includes(term)) score += 6;
      else if (storeL.includes(term)) score += 5;
      else if (descL.includes(term)) score += 2;
    }
    for (const term of terms) {
      if (term.length < 3 || queryTerms.includes(term)) continue;
      if (nameL.includes(term)) score += 4;
      else if (catL.includes(term)) score += 2;
    }
    if (maxBudget !== null && effectivePrice <= maxBudget) {
      score += 5;
    }
    if (maxBudget !== null && effectivePrice > maxBudget) {
      score -= 4;
    }
    if (wantsDiscount && p.discountPrice && p.discountPrice < p.price) {
      score += 8;
    }
    if (p.stock > 0) score += 1;
    if (p.featured) score += 0.5;
    score += p.rating * 0.1;

    return { p, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const matched = scored.filter((x) => x.score >= 3).slice(0, maxItems);

  if (matched.length >= 6) {
    return matched.map((x) => x.p);
  }

  // Fill remainder with diverse featured / high-rated in-stock picks across categories
  const chosenIds = new Set(matched.map((x) => x.p.id));
  const byCategory = new Map<string, GroceryProduct[]>();
  for (const p of catalog) {
    if (p.stock <= 0 || chosenIds.has(p.id)) continue;
    const list = byCategory.get(p.category) ?? [];
    list.push(p);
    byCategory.set(p.category, list);
  }

  const out = matched.map((x) => x.p);
  let round = 0;
  while (out.length < Math.min(maxItems, catalog.length) && round < 5) {
    for (const list of byCategory.values()) {
      const sorted = list.sort((a, b) => b.rating - a.rating);
      if (sorted[round] && out.length < maxItems) {
        out.push(sorted[round]);
      }
    }
    round++;
  }
  return out;
}

function buildCompactCatalogSummary(
  relevant: GroceryProduct[],
  fullCatalog: GroceryProduct[]
): string {
  const catCounts = new Map<string, number>();
  const storeNames = new Set<string>();
  for (const p of fullCatalog) {
    catCounts.set(p.category, (catCounts.get(p.category) ?? 0) + 1);
    storeNames.add(p.storeName);
  }

  const overviewLine = `STORE CATALOG OVERVIEW: ${fullCatalog.length} total items across ${storeNames.size} stores (${Array.from(storeNames).join(", ")}). Categories: ${Array.from(catCounts.entries())
    .map(([k, v]) => `${k} (${v})`)
    .join(", ")}. Delivery charge: Inside Dhaka 60 BDT, Outside Dhaka 120 BDT (64 districts).`;

  const lines = relevant.map((p) => {
    const effectivePrice =
      p.discountPrice && p.discountPrice > 0 ? p.discountPrice : p.price;
    const status = p.stock > 0 ? `in-stock (${p.stock})` : "OUT-OF-STOCK";
    return `- ${p.id} | ${p.name} | ${p.category} | ${p.storeName} | ${p.unit} | ${effectivePrice} BDT${p.discountPrice && p.discountPrice < p.price ? ` (was ${p.price})` : ""} | ${status}`;
  });

  return [
    overviewLine,
    "",
    `RELEVANT CATALOG ITEMS (${relevant.length} of ${fullCatalog.length}):`,
    lines.join("\n") || "None",
  ].join("\n");
}

function isCasualGreeting(queryText: string): boolean {
  const q = queryText.toLowerCase().trim().replace(/[!.,?]+/g, "");
  return /^(hi+|hello+|hey+|hlw|yo|salam|assalam\w*\s*alaikum|good\s*(morning|afternoon|evening|night)|kemon\s*ach[oe]|ki\s*khobor|who\s*are\s*you|what\s*can\s*you\s*do|help(\s*me)?)$/.test(
    q
  );
}

function isThanksOrBye(queryText: string): boolean {
  const q = queryText.toLowerCase().trim().replace(/[!.,?]+/g, "");
  return /^(thanks?|thank\s*you|thx|ty|dhonnobad|shukriya|bye+|goodbye|see\s*you|ok+|okay|cool|great|nice|got\s*it)$/.test(
    q
  );
}

function isDeliveryQuestion(queryText: string): boolean {
  const q = queryText.toLowerCase();
  return /delivery\s*(charge|fee|cost|time|koto)|shipping\s*(charge|fee|cost)|inside\s*dhaka|outside\s*dhaka|koto\s*taka\s*delivery|how\s*long.*deliver/.test(
    q
  );
}

function buildFallbackReply(
  queryText: string,
  catalog: GroceryProduct[]
): { reply: string; suggestedProductIds: string[] } {
  const q = queryText.toLowerCase().trim();
  const inStock = catalog.filter((p) => p.stock > 0);
  const outOfStock = catalog.filter((p) => p.stock === 0);

  if (isCasualGreeting(queryText)) {
    const isBanglish = /kemon|khobor|salam|assalam/.test(q);
    return {
      reply: isBanglish
        ? "Walaykum assalam! Ami bhalo achi. Aaj ki kinte ba ranna korte chan bolun — dudh, tel, shobji, rice, ba weekly bazaar list, sob kichui khuje dite parbo."
        : "Hello! Welcome to GreenBasket. What are you looking to buy or cook today? I can help with fresh produce, milk and oil brands, recipes, weekly lists, or delivery fees.",
      suggestedProductIds: [],
    };
  }

  if (isThanksOrBye(queryText)) {
    return {
      reply: "You are welcome. Let me know anytime you need help with your grocery list.",
      suggestedProductIds: [],
    };
  }

  if (isDeliveryQuestion(queryText)) {
    return {
      reply:
        "GreenBasket delivers across all 64 districts of Bangladesh. Delivery charge is 60 BDT Inside Dhaka and 120 BDT Outside Dhaka. You can also save up to 3 delivery addresses in your profile so checkout auto-fills next time.",
      suggestedProductIds: [],
    };
  }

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
    return {
      reply:
        "GreenBasket lists exact pack sizes on every item: leafy greens (250g) serve 2-3 salads, avocados (500g) include 3 medium fruits, dairy bottles are 1 Litre (about 4 glasses), and egg cartons come in 12-piece packs.",
      suggestedProductIds: [],
    };
  }

  const relevant = selectRelevantProducts(queryText, [], catalog, 4).filter(
    (p) => p.stock > 0
  );
  const picks = relevant.slice(0, 4);

  return {
    reply:
      picks.length > 0
        ? `Here are the best matching in-stock options from GreenBasket: ${picks
            .map((p) => `${p.name} (${p.discountPrice ?? p.price} BDT, ${p.unit})`)
            .join(", ")}.`
        : "Could you tell me a specific item, brand, meal, or budget you are looking for?",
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

function parseHeaderInt(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === "") return null;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : null;
}

function extractGroqRateLimits(headers: Headers): GroqRateLimitInfo | null {
  const limitRequests = parseHeaderInt(headers, "x-ratelimit-limit-requests");
  const remainingRequests = parseHeaderInt(headers, "x-ratelimit-remaining-requests");
  const resetRequests = headers.get("x-ratelimit-reset-requests");
  const limitTokens = parseHeaderInt(headers, "x-ratelimit-limit-tokens");
  const remainingTokens = parseHeaderInt(headers, "x-ratelimit-remaining-tokens");
  const resetTokens = headers.get("x-ratelimit-reset-tokens");

  if (
    limitRequests === null &&
    remainingRequests === null &&
    !resetRequests &&
    limitTokens === null &&
    remainingTokens === null &&
    !resetTokens
  ) {
    return null;
  }

  return {
    limitRequests,
    remainingRequests,
    resetRequests,
    limitTokens,
    remainingTokens,
    resetTokens,
    updatedAt: new Date().toISOString(),
  };
}

async function callGroqSlot(params: {
  slot: ProviderSlot;
  model: string;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant" | "model"; text: string }>;
  userMessage: string;
}): Promise<{
  reply: string;
  suggestedProductIds: string[];
  tokens: number;
  rateLimits: GroqRateLimitInfo | null;
}> {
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

  const rateLimits = extractGroqRateLimits(response.headers);

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const err = new Error(`Groq ${response.status}: ${errText.slice(0, 180)}`) as Error & {
      status?: number;
      rateLimits?: GroqRateLimitInfo | null;
    };
    err.status = response.status;
    err.rateLimits = rateLimits;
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
    rateLimits,
  };
}

export async function testAiProvider(providerId?: string) {
  const config = await getOrInitAiConfig();
  const providers = getConfiguredProviders();
  const slot =
    providers.find((p) => p.id === (providerId || config.activeProviderId)) ??
    providers[0];

  if (!slot) {
    return { ok: false, error: "No Groq API keys are configured in server env." };
  }

  const model = AVAILABLE_AI_MODELS.some((m) => m.id === config.activeModel)
    ? config.activeModel
    : env.groqDefaultModel || "openai/gpt-oss-120b";

  const startedAt = Date.now();
  try {
    const res = await callGroqSlot({
      slot,
      model,
      systemPrompt: 'Respond with strict JSON: {"reply":"ok","suggestedProductIds":[]}',
      history: [],
      userMessage: "ping",
    });

    const latencyMs = Date.now() - startedAt;
    await recordUsage({
      slot,
      model,
      ok: true,
      tokens: res.tokens,
      rateLimits: res.rateLimits,
    });
    return {
      ok: true,
      providerId: slot.id,
      label: slot.label,
      model,
      latencyMs,
      tokens: res.tokens,
      rateLimits: res.rateLimits,
    };
  } catch (error) {
    const typedErr = error as { status?: number; rateLimits?: GroqRateLimitInfo | null };
    const status = typedErr.status;
    const msg = (error as Error).message || "Provider test failed";
    await recordUsage({
      slot,
      model,
      ok: false,
      rateLimited: status === 429,
      error: msg,
      rateLimits: typedErr.rateLimits,
    });
    return {
      ok: false,
      providerId: slot.id,
      label: slot.label,
      model,
      error: msg,
      rateLimited: status === 429,
      rateLimits: typedErr.rateLimits ?? null,
    };
  }
}

router.post(
  "/chat",
  optionalAuthenticate,
  validateBody(chatSchema),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as z.infer<typeof chatSchema>;
    const userMessage = (body.message ?? body.prompt ?? "").trim();
    const authUser = req.user;
    const effectiveRole: "admin" | "manager" | "customer" | "guest" =
      authUser?.role ?? "guest";

    const [{ products, orders, users, stores, transactions, subscribers, aiUsage }, config] =
      await Promise.all([getCollections(), getOrInitAiConfig()]);

    const rawCatalog = await products.find({}, { projection: { _id: 0 } }).toArray();
    const catalog: GroceryProduct[] = rawCatalog.map((item) => stripMongoId<GroceryProduct>(item));
    const catalogMap = new Map(catalog.map((p) => [p.id, p]));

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

    // Keep context compact to prevent Groq 413 payload-too-large errors
    const relevantProducts = selectRelevantProducts(
      userMessage,
      body.history,
      catalog,
      14
    );

    const trimmedHistory = body.history.slice(-4).map((item) => ({
      role: item.role,
      text: item.text.slice(0, 360),
    }));

    let roleContextBlock = "";
    let roleIdentityLines: string[] = [];

    if (effectiveRole === "admin" && authUser) {
      const [customerCount, managerCount, storeCount, subscriberCount, orderList, txList] =
        await Promise.all([
          users.countDocuments({ role: "customer" }),
          users.countDocuments({ role: "manager" }),
          stores.countDocuments({}),
          subscribers.countDocuments({}),
          orders.find({}, { projection: { _id: 0, orderStatus: 1, totalAmount: 1 } }).toArray(),
          transactions.find({ paymentStatus: "Paid" }, { projection: { _id: 0, amount: 1 } }).toArray(),
        ]);
      const pendingOrders = orderList.filter(
        (o) => o.orderStatus !== "Delivered" && o.orderStatus !== "Cancel"
      ).length;
      const deliveredOrders = orderList.filter((o) => o.orderStatus === "Delivered").length;
      const cancelledOrders = orderList.filter((o) => o.orderStatus === "Cancel").length;
      const totalRevenue = txList.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
      const lowStockCount = catalog.filter((p) => p.stock > 0 && p.stock <= 6).length;
      const outOfStockCount = catalog.filter((p) => p.stock <= 0).length;

      roleIdentityLines = [
        `You are GreenBasket's Admin Platform Copilot talking to administrator ${authUser.name}.`,
        "You have verified admin access to the platform snapshot below. Answer analytics, revenue, order, store, subscriber, and inventory questions accurately using ONLY these real numbers.",
        "Helpful admin routes: /dashboard/admin, /dashboard/admin/managers, /dashboard/admin/transactions, /dashboard/admin/coupons, /dashboard/admin/subscribers, /dashboard/admin/ai-settings.",
        "Also answer product/shopping questions when asked, using suggestedProductIds only when products are requested.",
      ];
      roleContextBlock = [
        "LIVE ADMIN PLATFORM SNAPSHOT:",
        `- Customers: ${customerCount}, Store Managers: ${managerCount}, Stores: ${storeCount}`,
        `- Products: ${catalog.length} (Low stock 1-6: ${lowStockCount}, Out of stock: ${outOfStockCount})`,
        `- Orders: ${orderList.length} total (Active/Pending: ${pendingOrders}, Delivered: ${deliveredOrders}, Cancelled: ${cancelledOrders})`,
        `- Settled Paid Revenue: ${Math.round(totalRevenue)} BDT`,
        `- Newsletter Subscribers: ${subscriberCount}`,
      ].join("\n");
    } else if (effectiveRole === "manager" && authUser) {
      const storeId = authUser.storeId || "";
      const storeProducts = catalog.filter((p) => p.storeId === storeId);
      const storeOrders = storeId
        ? await orders
            .find({ storeId }, { projection: { _id: 0, orderStatus: 1, totalAmount: 1 } })
            .toArray()
        : [];
      const lowItems = storeProducts
        .filter((p) => p.stock > 0 && p.stock <= 6)
        .slice(0, 6)
        .map((p) => `${p.name} (${p.stock} left)`);
      const outItems = storeProducts
        .filter((p) => p.stock <= 0)
        .slice(0, 5)
        .map((p) => p.name);
      const activeOrders = storeOrders.filter(
        (o) => o.orderStatus !== "Delivered" && o.orderStatus !== "Cancel"
      ).length;
      const deliveredOrders = storeOrders.filter((o) => o.orderStatus === "Delivered").length;
      const storeSales = storeOrders
        .filter((o) => o.orderStatus !== "Cancel")
        .reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

      roleIdentityLines = [
        `You are GreenBasket's Store Operations Copilot talking to Store Manager ${authUser.name} (${authUser.storeName || "assigned store"}).`,
        "You ONLY have access to this manager's own store data below. NEVER reveal other stores' revenue, platform-wide metrics, or newsletter subscriber lists.",
        "Helpful manager routes: /dashboard/manager, /dashboard/manager/store, /dashboard/manager/add-product, /dashboard/manager/orders.",
      ];
      roleContextBlock = [
        `LIVE STORE SNAPSHOT (${authUser.storeName || storeId}):`,
        `- Total Store Products: ${storeProducts.length}`,
        `- Low Stock (1-6): ${lowItems.length > 0 ? lowItems.join(", ") : "None"}`,
        `- Out of Stock: ${outItems.length > 0 ? outItems.join(", ") : "None"}`,
        `- Store Orders: ${storeOrders.length} total (Active: ${activeOrders}, Delivered: ${deliveredOrders})`,
        `- Store Sales (non-cancelled): ${Math.round(storeSales)} BDT`,
      ].join("\n");
    } else {
      roleIdentityLines = [
        `You are GreenBasket's friendly grocery shopping assistant in Bangladesh${authUser ? ` helping customer ${authUser.name}` : ""}.`,
        "STRICT PRIVACY: You have NO access to admin analytics, platform revenue, other customers' orders, or subscriber emails. Politely decline if asked.",
      ];
    }

    const systemPrompt = [
      ...roleIdentityLines,
      "CONVERSATION RULES:",
      "- For casual greetings (hi, hello, hey, salam, assalamu alaikum, kemon acho), thanks, or goodbyes, reply naturally in 1-2 sentences with suggestedProductIds: [].",
      "- Only include suggestedProductIds when the user asks for products, brands, recipes, meal lists, budgets, offers, or alternatives.",
      "- Store policies: Delivery is 60 BDT Inside Dhaka and 120 BDT Outside Dhaka (64 districts). Users can save up to 3 delivery addresses. Payments: Stripe, SSLCommerz, or Cash on Delivery.",
      "- Reply in the user's language (English, Bangla, or Banglish). Keep answers concise, clean Markdown, zero emojis.",
      "- Put product IDs ONLY in suggestedProductIds (max 4 IDs) — never print raw IDs inside the reply text.",
      'Return STRICT JSON ONLY: {"reply": "string", "suggestedProductIds": ["id1", ...]}',
      ...(roleContextBlock ? ["", roleContextBlock] : []),
      "",
      buildCompactCatalogSummary(relevantProducts, catalog),
    ].join("\n");

    let replyText = "";
    let matchedIds: string[] = [];
    let usedMeta: {
      providerId: string;
      label: string;
      provider: string;
      model: string;
      role: "admin" | "manager" | "customer" | "guest";
      switchedFrom?: string;
    } | null = null;
    let source: "groq" | "catalog-fallback" = "catalog-fallback";
    let switchedFrom: string | undefined;

    for (const slot of candidates) {
      const modelToUse = AVAILABLE_AI_MODELS.some((m) => m.id === config.activeModel)
        ? config.activeModel
        : env.groqDefaultModel || "openai/gpt-oss-120b";

      try {
        const aiResult = await callGroqSlot({
          slot,
          model: modelToUse,
          systemPrompt,
          history: trimmedHistory,
          userMessage,
        });

        await recordUsage({
          slot,
          model: modelToUse,
          ok: true,
          tokens: aiResult.tokens,
          rateLimits: aiResult.rateLimits,
        });

        replyText = aiResult.reply;
        matchedIds = aiResult.suggestedProductIds;
        source = slot.provider;
        usedMeta = {
          providerId: slot.id,
          label: slot.label,
          provider: slot.provider,
          model: modelToUse,
          role: effectiveRole,
          ...(switchedFrom ? { switchedFrom } : {}),
        };
        break;
      } catch (error) {
        const typedErr = error as { status?: number; rateLimits?: GroqRateLimitInfo | null };
        const status = typedErr.status;
        const msg = (error as Error).message || "Provider failed";
        await recordUsage({
          slot,
          model: modelToUse,
          ok: false,
          rateLimited: status === 429,
          error: msg,
          rateLimits: typedErr.rateLimits,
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

    // Do NOT force random products on casual greetings, thanks, or general questions
    res.json({
      success: true,
      source,
      meta: usedMeta ?? {
        providerId: "fallback",
        label: "Catalog Fallback",
        provider: "local",
        model: "catalog-search",
        role: effectiveRole,
      },
      reply: replyText,
      suggestedProductIds: validSuggestions.map((p) => p.id),
      suggestions: validSuggestions,
    });
  })
);

export default router;
