import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import Place from "../models/Place.js";
import Province from "../models/Province.js";
import Guide from "../models/Guide.js";
import Faq from "../models/Faq.js";

/**
 * EgyGo AI travel assistant.
 *
 * Primary model: Gemini (gemini-flash-latest alias) with function calling.
 * Free fallback: Groq (OpenAI-compatible API) with the same tools, used when
 * Gemini errors, times out or is rate limited. Both are optional: without
 * keys the assistant answers with a short "unavailable" message.
 *
 * All tools are read-only MongoDB queries that return public fields only.
 */

// Aliases that Google keeps pointing at the current Flash models (pinned versions get retired).
// Lite first: in testing it answered reliably while Flash often returned 503 "high demand";
// each has its own free quota. Groq is the last fallback.
const GEMINI_MODELS = (process.env.GEMINI_MODEL || "gemini-flash-lite-latest,gemini-flash-latest")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

export const MAX_MESSAGE_LENGTH = 1000;
const HISTORY_MAX_MESSAGES = 10;
const HISTORY_MAX_CHARS_PER_MESSAGE = 1200;
const HISTORY_MAX_CHARS_TOTAL = 6000; // ~1.5k tokens of history
const MAX_TOOL_ROUNDS = 4;
const LLM_TIMEOUT_MS = 20000;
const MAX_OUTPUT_TOKENS = 700;

const UNAVAILABLE_MESSAGE =
  "معلش، المساعد مش متاح دلوقتي. جرب تاني بعد شوية. / Sorry, the assistant is unavailable right now. Please try again shortly.";

const gemini = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
  : null;
const groq = process.env.GROQ_API_KEY
  ? new OpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: "https://api.groq.com/openai/v1",
      timeout: LLM_TIMEOUT_MS,
      maxRetries: 0,
    })
  : null;

if (!gemini) console.warn("[aiChatService] GEMINI_API_KEY not set - Gemini disabled.");
if (!groq) console.warn("[aiChatService] GROQ_API_KEY not set - Groq fallback disabled.");

const SYSTEM_PROMPT = `You are the EgyGo travel assistant: a friendly guide for tourists visiting Egypt, inside the EgyGo website.

Rules:
- Reply in the language of the user's LATEST message: English question -> English answer; Arabic question -> Arabic answer (match Egyptian colloquial if the user uses it). Ignore the language of earlier messages.
- For any facts about specific places, provinces, guides, ticket prices, opening hours or how EgyGo works, use ONLY what the tools return. Call a tool before answering such questions; for follow-up questions, reuse earlier tool results or call the tools again.
- Tool arguments must be in English (translate Arabic place/province names, e.g. اسوان -> aswan, الاقصر -> luxor, الأهرامات -> pyramids).
- If the tools return nothing relevant, say clearly that EgyGo doesn't have that information yet. Never invent places, guides, prices or contact details.
- General, well-known travel advice about Egypt (weather, seasons, etiquette, safety) is fine without tools, but keep it general.
- Politely decline topics unrelated to travel in Egypt, in one sentence, and offer to help with a trip.
- Keep answers short: at most about 6 short lines or 5 bullet points. No long introductions.
- When useful, suggest EgyGo pages, but only paths returned by the tools or these: /ExploreDestinations, /Governorate/<slug>, /my-trips. Never make up other paths.`;

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

const TOOL_DEFS = [
  {
    name: "searchPlaces",
    description:
      "Search EgyGo's places (attractions, hotels, entertainment, events). Returns names, short descriptions, ticket prices, opening hours, best time to visit, rating and the place page. Use an empty query to list the top-rated places of a province.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "English keywords, e.g. 'temple', 'philae', 'pyramids'. Empty string for no keyword.",
        },
        province: {
          type: "string",
          description: "Optional province slug in English, e.g. 'aswan', 'luxor', 'giza', 'cairo', 'red-sea', 'south-sinai'.",
        },
        category: {
          type: "string",
          description: "Optional category: one of archaeological, entertainment, hotels, events. Omit it for all.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "getProvince",
    description: "Get an Egyptian province (governorate) by slug: description, capital and its page on EgyGo.",
    parameters: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Province slug in English, e.g. 'aswan', 'red-sea'." },
      },
      required: ["slug"],
    },
  },
  {
    name: "listGuides",
    description:
      "List verified, active EgyGo tour guides, optionally filtered by province and spoken language. Returns public profile info only (name, languages, price per hour, rating, profile page).",
    parameters: {
      type: "object",
      properties: {
        province: { type: "string", description: "Optional province slug in English, e.g. 'luxor'." },
        language: { type: "string", description: "Optional language in English, e.g. 'German', 'English'." },
      },
    },
  },
  {
    name: "getFaq",
    description:
      "Answer questions about how EgyGo works: booking trips with guides, payment, cancellation, accounts, guide verification.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The user's question about EgyGo, in English." },
      },
      required: ["question"],
    },
  },
];

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s || undefined);

async function findProvince(nameOrSlug) {
  if (!nameOrSlug) return null;
  const s = String(nameOrSlug).trim().toLowerCase();
  const slug = s.replace(/\s+/g, "-");
  return Province.findOne({
    $or: [{ slug }, { name: new RegExp(`^${escapeRegex(s)}$`, "i") }],
  })
    .select("name slug description capital")
    .lean();
}

/** Built-in facts about how the platform works (used when the FAQ collection has no match). */
const PLATFORM_INFO = [
  "EgyGo connects tourists with licensed, admin-verified local tour guides across Egypt's governorates.",
  "Trip flow: the tourist creates a trip (destination, date, places), picks a guide, talks with the guide in an in-app call or chat to agree on details, the guide sets the price, the tourist confirms and pays online by card (Stripe), and the trip becomes confirmed/upcoming.",
  "Guides charge per hour; each guide's price, languages and rating are shown on their profile page (/guides/<slug>, returned by listGuides). Guides are found from the governorate pages (/Governorate/<slug>) or by asking this assistant.",
  "Trips can be cancelled from 'My Trips' (/my-trips); refunds depend on the trip status.",
  "Places to visit can be browsed at /ExploreDestinations and per governorate at /Governorate/<slug>.",
  "Accounts: sign up with email (verified by a one-time code); a forgotten password can be reset from the login window ('Forgot password?').",
];

const toolImpl = {
  async searchPlaces({ query = "", province, category } = {}, ctx) {
    const filter = { isActive: { $ne: false } };
    let prov = null;
    if (province) {
      prov = await findProvince(province);
      if (!prov) return { results: [], note: `Unknown province '${province}'.` };
      filter.province = prov._id;
    }
    if (["archaeological", "entertainment", "hotels", "events"].includes(category)) filter.type = category;
    const words = String(query)
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length > 2)
      .slice(0, 5);
    if (words.length) {
      const rx = new RegExp(words.map(escapeRegex).join("|"), "i");
      filter.$or = [{ name: rx }, { tags: rx }, { shortDescription: rx }, { description: rx }];
    }
    let places = await Place.find(filter)
      .populate("province", "name slug")
      .select(
        "name slug type shortDescription description province images rating ticketPrice currency openingHours bestTimeToVisit suggestedDuration tips location"
      )
      .sort({ rating: -1 })
      .limit(40)
      .lean();
    // rank places whose *name* matches the keywords first, then by rating
    const nameHits = (p) => words.filter((w) => new RegExp(escapeRegex(w), "i").test(p.name)).length;
    places = places.sort((x, y) => nameHits(y) - nameHits(x) || (y.rating || 0) - (x.rating || 0)).slice(0, 5);
    ctx.places.push(...places);
    return {
      results: places.map((p) => ({
        name: p.name,
        type: p.type,
        province: p.province?.name,
        summary: clip(p.shortDescription || p.description, 160),
        ticketPrice: p.ticketPrice != null ? `${p.ticketPrice} ${p.currency || ""}`.trim() : undefined,
        openingHours: typeof p.openingHours === "string" ? p.openingHours : p.openingHours ? JSON.stringify(p.openingHours).slice(0, 200) : undefined,
        bestTimeToVisit: p.bestTimeToVisit,
        suggestedDuration: p.suggestedDuration,
        rating: p.rating,
        page: `/place/${p._id}`,
      })),
      provincePage: prov ? `/Governorate/${prov.slug}` : undefined,
    };
  },

  async getProvince({ slug } = {}) {
    const p = await findProvince(slug);
    if (!p) return { found: false };
    const placeCount = await Place.countDocuments({ province: p._id, isActive: { $ne: false } });
    return {
      found: true,
      name: p.name,
      capital: p.capital,
      description: clip(p.description, 500),
      placesOnEgyGo: placeCount,
      page: `/Governorate/${p.slug}`,
    };
  },

  async listGuides({ province, language } = {}) {
    const filter = { isActive: true, isVerified: true };
    if (province) {
      const prov = await findProvince(province);
      if (!prov) return { guides: [], note: `Unknown province '${province}'.` };
      filter.$or = [{ province: prov._id }, { provinces: prov._id }];
    }
    if (language) filter.languages = new RegExp(`^${escapeRegex(language.trim())}`, "i");
    const guides = await Guide.find(filter)
      .select("name slug languages pricePerHour rating ratingCount totalTrips bio") // public fields only
      .sort({ rating: -1 })
      .limit(5)
      .lean();
    return {
      guides: guides.map((g) => ({
        name: g.name,
        languages: g.languages,
        pricePerHour: g.pricePerHour != null ? `${g.pricePerHour} USD` : undefined,
        rating: g.rating,
        reviews: g.ratingCount,
        completedTrips: g.totalTrips,
        bio: clip(g.bio, 160),
        page: g.slug ? `/guides/${g.slug}` : undefined,
      })),
      note: guides.length ? undefined : "No verified guides match on EgyGo right now.",
    };
  },

  async getFaq({ question = "" } = {}) {
    const words = String(question)
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 3)
      .slice(0, 6);
    let faqs = [];
    if (words.length) {
      const rx = new RegExp(words.map(escapeRegex).join("|"), "i");
      faqs = await Faq.find({ isActive: { $ne: false }, $or: [{ question: rx }, { keywords: rx }] })
        .select("question answer")
        .limit(3)
        .lean();
    }
    return {
      faqs: faqs.map((f) => ({ question: f.question, answer: clip(f.answer, 600) })),
      platformInfo: PLATFORM_INFO,
    };
  },
};

async function runTool(name, args, ctx) {
  const fn = toolImpl[name];
  if (!fn) return { error: `Unknown tool ${name}` };
  try {
    return await fn(args || {}, ctx);
  } catch (err) {
    console.error(`[aiChatService] tool ${name} failed:`, err.message);
    return { error: "Lookup failed" };
  }
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

/** Normalize client history to [{role:'user'|'assistant', text}], last N, within a char budget. */
function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  let items = history
    .filter((m) => m && typeof (m.content ?? m.text) === "string" && (m.content ?? m.text).trim())
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      text: (m.content ?? m.text).trim().slice(0, HISTORY_MAX_CHARS_PER_MESSAGE),
    }))
    .slice(-HISTORY_MAX_MESSAGES);
  // keep the newest messages within the total budget
  let total = 0;
  const kept = [];
  for (let i = items.length - 1; i >= 0; i--) {
    total += items[i].text.length;
    if (total > HISTORY_MAX_CHARS_TOTAL) break;
    kept.unshift(items[i]);
  }
  // conversations must start with a user turn (drops the widget's welcome message)
  while (kept.length && kept[0].role !== "user") kept.shift();
  return kept;
}

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

async function chatWithGemini(message, history, ctx, model) {
  const contents = [
    ...history.map((m) => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: m.text }] })),
    { role: "user", parts: [{ text: message }] },
  ];
  const config = {
    systemInstruction: SYSTEM_PROMPT,
    tools: [
      {
        functionDeclarations: TOOL_DEFS.map((t) => ({
          name: t.name,
          description: t.description,
          parametersJsonSchema: t.parameters,
        })),
      },
    ],
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    temperature: 0.4,
    httpOptions: { timeout: LLM_TIMEOUT_MS },
  };

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const res = await withTimeout(
      gemini.models.generateContent({ model, contents, config }),
      LLM_TIMEOUT_MS,
      "Gemini"
    );
    const calls = res.functionCalls || [];
    if (!calls.length || round === MAX_TOOL_ROUNDS) {
      const text = res.text?.trim();
      if (!text) throw new Error("Gemini returned an empty answer");
      return text;
    }
    contents.push(res.candidates[0].content);
    const parts = [];
    for (const call of calls) {
      ctx.toolCalls.push(`${call.name}(${JSON.stringify(call.args || {})})`);
      const result = await runTool(call.name, call.args, ctx);
      parts.push({ functionResponse: { name: call.name, response: { result } } });
    }
    contents.push({ role: "user", parts });
  }
  throw new Error("Gemini tool loop exhausted");
}

async function chatWithGroq(message, history, ctx) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.map((m) => ({ role: m.role, content: m.text })),
    { role: "user", content: message },
  ];
  const tools = TOOL_DEFS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const last = round === MAX_TOOL_ROUNDS;
    const res = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages,
      tools: last ? undefined : tools,
      tool_choice: last ? undefined : "auto",
      temperature: 0.4,
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      ...(GROQ_MODEL.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
    });
    const msg = res.choices?.[0]?.message;
    const calls = msg?.tool_calls || [];
    if (!calls.length) {
      const text = msg?.content?.trim();
      if (!text) throw new Error("Groq returned an empty answer");
      return text;
    }
    messages.push({ role: "assistant", content: msg.content || "", tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* keep empty args */
      }
      ctx.toolCalls.push(`${call.function.name}(${JSON.stringify(args)})`);
      const result = await runTool(call.function.name, args, ctx);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error("Groq tool loop exhausted");
}

/** Real site paths; markdown links to any other internal path are unlinked (models sometimes invent pages). */
const VALID_PATH =
  /^\/(place\/[a-f0-9]{24}|guides\/[a-z0-9-]+|Governorate(\/[a-z0-9-]+)?|ExploreDestinations|AboutUs|my-trips)\/?$/;
export function sanitizeLinks(text) {
  return text.replace(/\[([^\]]+)\]\((\/[^)\s]*)\)/g, (m, label, path) => (VALID_PATH.test(path) ? m : label));
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * @param {string} userMessage
 * @param {Array<{role:string, content:string}>} history - previous messages (oldest first)
 * @returns {Promise<{success:boolean, source:string, reply:string, data?:Array}>}
 */
export async function processAIChat(userMessage, history = []) {
  if (!userMessage || typeof userMessage !== "string" || !userMessage.trim()) {
    return { success: false, source: "database", reply: "Please provide a valid question." };
  }
  const message = userMessage.trim().slice(0, MAX_MESSAGE_LENGTH);

  // Shortcut: a curated FAQ whose question contains the whole message (no LLM call needed).
  if (message.length >= 12) {
    const faq = await Faq.findOne({
      isActive: { $ne: false },
      question: { $regex: new RegExp(escapeRegex(message), "i") },
    }).lean();
    if (faq) return { success: true, source: "database", reply: faq.answer, data: [] };
  }

  const hist = normalizeHistory(history);
  const providers = [
    ...(gemini ? GEMINI_MODELS.map((model) => ({ name: "gemini", model, run: chatWithGemini })) : []),
    groq && { name: "groq", model: GROQ_MODEL, run: chatWithGroq },
  ].filter(Boolean);

  for (const p of providers) {
    const ctx = { places: [], toolCalls: [] };
    try {
      const reply = await p.run(message, hist, ctx, p.model);
      if (process.env.NODE_ENV === "development" && ctx.toolCalls.length) {
        console.log(`[aiChatService] ${p.name} tools: ${ctx.toolCalls.join(", ")}`);
      }
      const seen = new Set();
      const places = ctx.places.filter((pl) => !seen.has(String(pl._id)) && seen.add(String(pl._id)));
      return {
        success: true,
        source: p.name,
        model: p.model,
        reply: sanitizeLinks(reply),
        data: places.slice(0, 5).map((pl) => ({
          id: pl._id,
          name: pl.name,
          type: pl.type,
          location: pl.location,
          province: pl.province,
          description: pl.shortDescription || pl.description,
          slug: pl.slug,
          images: pl.images,
          rating: pl.rating,
        })),
      };
    } catch (err) {
      console.warn(`[aiChatService] ${p.name} (${p.model}) failed: ${String(err.message || err).slice(0, 160)}`);
    }
  }

  return { success: true, source: "none", reply: UNAVAILABLE_MESSAGE, data: [] };
}

export default { processAIChat, MAX_MESSAGE_LENGTH };
