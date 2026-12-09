// Ready-made plans for the iPhone app: GET /api/plans?city=<id>&vibe=<id>&v=1
//
// The app shows the first couple of plans for a city and vibe without making the person
// wait for a live search. This endpoint makes those plans (two per city and vibe, each a
// real reply to the request the app sends for a live search, with one line added: the
// titles already used, so that a new plan gets a title of its own) and keeps them for the
// day, so that however many people open the app, each city and vibe is searched at most
// a few times a day:
//
//   1. Vercel's CDN keeps the whole reply until midnight in India, and afterwards may
//      serve the old one while it fetches a new one (the Cache-Control header below).
//   2. Behind that, the plans are kept in Vercel's Runtime Cache, keyed by the day. The
//      CDN keeps a copy per region and per deployment; this is what stops each of those
//      copies from costing a search of its own. Each running copy of the function also
//      remembers what it made, in case that store loses it.
//
// Nothing here is specific to Vercel: createPlansHandler() takes the Anthropic client, the
// store and the clock as arguments (api/plans.js supplies the real ones, test/ the fakes).

import Anthropic from "@anthropic-ai/sdk";
import { CITIES, VIBES, VARIATIONS, APP_PLAN_TITLES } from "./catalog.js";

// ── The request ──────────────────────────────────────────────────────────────
// Keep these in step with Config.swift and PlannerAPI.swift in ios/FarziDate: the plans
// must be what the app's own search would have returned. ios/Tools/check_parity.sh
// compares the two for every city, vibe and search variation. The one thing the website
// adds is the last line of the message, about titles (titleRule below).

export const MODEL = "claude-sonnet-5-5";
/** Thinking is on by default on this model and counts toward the limit, so leave headroom. */
export const MAX_TOKENS = 16000;
export const EFFORT = "low";
export const WEB_SEARCH_TOOL = "web_search_20250305";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const IST_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;

/** "December 2026", in Indian time. Event searches name the month so the results are current. */
export function monthYearIST(nowMs) {
  const date = new Date(nowMs + IST_OFFSET_MS);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function buildPrompt({ city, vibe, round, exclude = [], monthYear }) {
  const variations = VARIATIONS[city.id]?.[vibe] ?? [];
  const variation = variations.length ? variations[round % variations.length] : { focus: "best date spots", areas: city.name, extra: "" };
  const avoid = exclude.length ? ` AVOID: ${exclude.join(", ")}.` : "";

  switch (vibe) {
    case "sundress":
      return `Search for "${variation.focus} ${variation.areas} ${city.name}" and plan a casual romantic daytime date. ${variation.extra}${avoid} Give 4 stops: café/brunch, scenic walk, activity, golden-hour spot. Real ${city.name} places only.`;
    case "finedine":
      return `Search for "${variation.focus} ${variation.areas} ${city.name}" and plan an elegant date night. ${variation.extra}${avoid} Give 4 stops: cocktails, fine dining, scenic drive, nightcap. Real ${city.name} places only.`;
    case "event":
      return `Search for "${variation.focus} ${city.name} ${monthYear}" and plan a date around it. ${variation.extra}${avoid} Give 4 stops: dinner, main event, post-event hangout, late-night spot. Real current events in ${city.name} only.`;
    default:
      throw new Error(`unknown vibe: ${vibe}`);
  }
}

export function systemPrompt(city) {
  return `You are a date planner for ${city.name}, India. After searching, respond with ONLY a JSON object. No preamble, no markdown fences, no explanation. Start with { and end with }.`;
}

/** A title longer than this is cut short when it is quoted in a request. */
const TITLE_MAX = 80;

/** A title as it is quoted in a request: on one line, without double quotes, not too long. */
function quotable(title) {
  const plain = title.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/["“”„‟«»]/g, "'").trim();
  return [...plain].slice(0, TITLE_MAX).join("").trim();
}

/**
 * The line that asks for a title nobody has seen yet. The app's own searches do not have
 * it; the website adds it with the titles of its recent plans and of the plans bundled with
 * the app, because the model otherwise comes back to the same few titles.
 */
function titleRule(titles) {
  const quoted = titles.map(quotable).filter(Boolean).map((title) => `"${title}"`);
  return quoted.length ? `\nThe title must be new. Do not use any of these titles, or a small variation of one: ${quoted.join("; ")}.` : "";
}

/** The reply format the app asks for: the web page's fields, with word limits for a phone. */
export function userMessage(prompt, city, avoidTitles = []) {
  return `${prompt}

Reply with ONLY this JSON (no other text):
{
  "title": "creative plan name, at most 6 words",
  "summary": "one romantic line, at most 12 words",
  "stops": [
    {"emoji": "☕", "name": "Real Place Name, Area", "time": "4:00 PM", "description": "one vivid sentence, at most 16 words", "tip": "insider tip, at most 9 words", "cost": "₹800-1200"}
  ],
  "total_budget": "₹X-Y",
  "what_to_wear": "style tip, at most 6 words",
  "playlist_mood": "spotify search term"
}
Exactly 4 stops with real ${city.name} places and specific area names, listed in time order. This is read on a phone: keep every field within its word limit, and write each name as "Place, Area" with nothing in brackets.${titleRule(avoidTitles)}`;
}

/** With no `avoidTitles` this is the app's request, to the letter. */
export function requestBody({ city, vibe, round, exclude = [], monthYear, avoidTitles = [] }) {
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { effort: EFFORT },
    system: systemPrompt(city),
    tools: [{ type: WEB_SEARCH_TOOL, name: "web_search" }],
    messages: [{ role: "user", content: userMessage(buildPrompt({ city, vibe, round, exclude, monthYear }), city, avoidTitles) }],
  };
}

// ── Reading the reply ────────────────────────────────────────────────────────
// A port of PlanParser.swift, which is itself a port of the reply handling in src/App.jsx.
// The model is asked for bare JSON, but a reply can arrive with a preamble, markdown
// fences, citation tags, or with the JSON split across several text blocks, so parsing
// falls back step by step. check_parity.sh runs both parsers over the same awkward replies.

export class PlanError extends Error {}

// Unicode White_Space, which is what Swift's Character.isWhitespace and
// CharacterSet.whitespacesAndNewlines cover (JavaScript's \s differs at the edges).
const SPACE = "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000";
const SPACES = new RegExp(`[${SPACE}]+`, "u");
const OUTER_SPACES = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");
// \s as NSRegularExpression defines it.
const S = "[\\t\\n\\f\\r\\p{Z}]";

const CITATION_PATTERNS = [
  "</?antml:cite[^>]*>",
  "</?cite[^>]*>",
  "</?source[^>]*>",
  "</?search_result[^>]*>",
  "</?document[^>]*>",
  'cite index="[^"]*">',
  "<[a-z_]+:[a-z_]+[^>]*>",
  "</[a-z_]+:[a-z_]+>",
].map((pattern) => new RegExp(pattern, "giu"));

const REPAIRS = [
  [/[\x00-\x1F\x7F]/g, " "],
  [new RegExp(`,${S}*\\}`, "gu"), "}"],
  [new RegExp(`,${S}*\\]`, "gu"), "]"],
];

const STOPS_ARRAY = new RegExp(`"stops"${S}*:${S}*\\[([\\s\\S]*)\\]`, "u");
const STOP_OBJECT = new RegExp(`\\{[^{}]*?"name"${S}*:${S}*"([^"]+)"[^{}]*?\\}`, "gu");

const trim = (text) => text.replace(OUTER_SPACES, "");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Removes the citation and search markup that can leak into the model's text. */
export function stripCitations(text) {
  let out = text;
  for (const pattern of CITATION_PATTERNS) out = out.replace(pattern, "");
  return out;
}

/** Strips markup and collapses runs of whitespace; anything but text or a number becomes "". */
function clean(value) {
  let raw;
  if (typeof value === "string") raw = value;
  else if (typeof value === "number") raw = String(value);
  else if (typeof value === "boolean") raw = value ? "1" : "0";
  else return "";
  return stripCitations(raw).split(SPACES).filter(Boolean).join(" ");
}

function jsonObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function makeStop(object) {
  return {
    emoji: clean(object.emoji),
    name: clean(object.name),
    time: clean(object.time),
    description: clean(object.description),
    tip: clean(object.tip),
    cost: clean(object.cost),
  };
}

function makePlan(object, cityName) {
  return {
    title: clean(object.title) || `Your ${cityName} Date Plan`,
    summary: clean(object.summary),
    stops: (Array.isArray(object.stops) ? object.stops : []).filter(isObject).map(makeStop),
    total_budget: clean(object.total_budget),
    what_to_wear: clean(object.what_to_wear),
    playlist_mood: clean(object.playlist_mood),
  };
}

/** Every top-level {...} in the text with balanced braces, ignoring braces inside strings. */
function balancedObjects(text) {
  const objects = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "{") {
      index += 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let cursor = index; cursor < text.length; cursor++) {
      const char = text[cursor];
      if (escaped) { escaped = false; continue; }
      if (char === "\\") { escaped = true; continue; }
      if (char === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
      if (depth === 0) { end = cursor; break; }
    }
    // An object that never closes is a cut-off reply: nothing after it can be balanced.
    if (end < 0) break;
    objects.push(text.slice(index, end + 1));
    index = end + 1;
  }
  return objects;
}

/** Fixes the two common ways the JSON is almost valid: raw control characters and trailing commas. */
function repaired(text) {
  let out = text;
  for (const [pattern, replacement] of REPAIRS) out = out.replace(pattern, replacement);
  return out;
}

/** The first `"key": "value"` in the text, cleaned; "" when there is none. */
function field(key, text) {
  const match = new RegExp(`"${key}"${S}*:${S}*"([^"]*)"`, "u").exec(text);
  return clean(match ? match[1] : undefined);
}

export function planFromText(fullText, cityName) {
  const cleaned = trim(stripCitations(fullText).replace(/```json/giu, "").replace(/```/g, ""));

  // 1. The whole reply is the JSON object.
  const whole = jsonObject(cleaned);
  if (whole && whole.stops) {
    const plan = makePlan(whole, cityName);
    if (plan.stops.length === 0) throw new PlanError("No stops");
    return plan;
  }

  // 2. The object sits somewhere inside the reply: try each balanced {...}, longest first.
  const candidates = balancedObjects(cleaned)
    .map((text, offset) => ({ text, offset }))
    .sort((a, b) => b.text.length - a.text.length || a.offset - b.offset)
    .map((candidate) => candidate.text);
  for (const candidate of candidates) {
    if (!candidate.includes("stops")) continue;
    for (const text of [candidate, repaired(candidate)]) {
      const object = jsonObject(text);
      if (object) {
        const plan = makePlan(object, cityName);
        if (plan.stops.length > 0) return plan;
      }
    }
  }

  // 3. Last resort: pull the stops out with regular expressions.
  const inner = STOPS_ARRAY.exec(cleaned)?.[1];
  if (inner !== undefined) {
    const stops = [];
    for (const match of inner.matchAll(STOP_OBJECT)) {
      const raw = match[0];
      const object = jsonObject(raw);
      if (object) {
        stops.push(makeStop(object));
        continue;
      }
      const name = field("name", raw);
      if (!name) continue;
      stops.push({
        emoji: field("emoji", raw) || "📍",
        name,
        time: field("time", raw),
        description: field("description", raw) || "A great spot.",
        tip: field("tip", raw),
        cost: field("cost", raw),
      });
    }
    if (stops.length >= 2) {
      return {
        title: field("title", cleaned) || `Your ${cityName} Date Plan`,
        summary: field("summary", cleaned) || "A curated date across the city's best.",
        stops,
        total_budget: field("total_budget", cleaned),
        what_to_wear: field("what_to_wear", cleaned),
        playlist_mood: field("playlist_mood", cleaned),
      };
    }
  }

  throw new PlanError("Parse failed");
}

/** Turns a Messages API reply into a plan. Only `text` blocks carry the answer. */
export function planFromMessage(message, cityName) {
  if (!isObject(message)) throw new PlanError("Parse failed");
  if (message.error) {
    const error = message.error;
    const text = isObject(error) && typeof error.message === "string" && error.message ? error.message : typeof error === "string" ? error : "";
    throw new PlanError(text || "Unknown error");
  }

  let fullText = "";
  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (isObject(block) && block.type === "text" && typeof block.text === "string" && block.text !== "") fullText += block.text + "\n";
  }
  fullText = trim(fullText);
  if (fullText === "") throw new PlanError("Empty");
  return planFromText(fullText, cityName);
}

// ── What makes a plan good enough to keep ────────────────────────────────────

/** Minutes into the day; anything before 5 AM counts as late night. null if no time is given. */
function minutesOf(time) {
  const match = /(\d{1,2})(?::(\d{2}))?\s*([AP]M)/i.exec(time);
  if (!match) return null;
  const minutes = (Number(match[1]) % 12) * 60 + Number(match[2] || 0) + (match[3].toUpperCase() === "PM" ? 720 : 0);
  return minutes < 300 ? minutes + 1440 : minutes;
}

/** Why a plan cannot be used, or null if it is fine. A parsed plan can still be the wrong shape. */
export function planFlaw(plan) {
  if (plan.stops.length !== 4) return `${plan.stops.length} stops instead of 4`;
  if (plan.stops.some((stop) => !stop.name || !stop.description)) return "a stop has no name or no description";
  let previous = -1;
  for (const stop of plan.stops) {
    const minutes = minutesOf(stop.time);
    if (minutes === null) continue;
    if (minutes < previous) return "stops out of time order";
    previous = minutes;
  }
  return null;
}

/**
 * "Third Wave Coffee, Indiranagar" -> "thirdwavecoffee": the place, without its area, its
 * capitals, its accents or its punctuation. The app has the same rule (Planner.placeKey).
 */
export function placeKey(name) {
  return name.split(",")[0].normalize("NFD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Whether two place keys name the same place: the same key, or one that only adds to the
 * other ("indiagate" and "indiagatelawns"). Short keys have to match exactly. The app has
 * the same rule (Stop.samePlace).
 */
export function samePlace(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = [...a].length <= [...b].length ? [a, b] : [b, a];
  return [...short].length >= 6 && long.startsWith(short);
}

const stopNames = (plans) => plans.flatMap((plan) => plan.stops.map((stop) => stop.name));

/**
 * "Brunch, Blooms & Golden Hour" -> "brunchbloomsandgoldenhour": a title without its
 * capitals, accents or punctuation, and with "&" read as "and", so that the same title
 * written two ways is seen to be the same.
 */
export function titleKey(title) {
  return title.normalize("NFD").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]/gu, "");
}

/** The titles in a list, each once and in the same order. One with no letters in it is left out. */
function distinctTitles(titles, limit = Infinity) {
  const seen = new Set();
  const distinct = [];
  for (const title of titles) {
    if (distinct.length >= limit) break;
    const key = typeof title === "string" ? titleKey(title) : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    distinct.push(title);
  }
  return distinct;
}

/**
 * The titles used before an entry's own day, newest first. An entry saved before titles
 * were kept (or with something else in their place) only knows the previous set's.
 */
const earlierTitles = (entry) => (Array.isArray(entry.titles) ? entry.titles : (entry.older?.plans ?? []).map((plan) => plan.title));

function isStoredPlan(plan) {
  const text = (value) => typeof value === "string";
  return isObject(plan) && [plan.title, plan.summary, plan.total_budget, plan.what_to_wear, plan.playlist_mood].every(text)
    && Array.isArray(plan.stops) && plan.stops.length > 0
    && plan.stops.every((stop) => isObject(stop) && [stop.emoji, stop.name, stop.time, stop.description, stop.tip, stop.cost].every(text));
}

// ── Days ─────────────────────────────────────────────────────────────────────
// Plans belong to a day in India (they change at midnight there). Their `generated` date
// is the UTC date, in the same form as the plans bundled with the app, which reads both.

const istDay = (nowMs) => Math.floor((nowMs + IST_OFFSET_MS) / DAY_MS);
const secondsToIstMidnight = (nowMs) => Math.ceil((DAY_MS - ((nowMs + IST_OFFSET_MS) % DAY_MS)) / 1000);
const utcDate = (nowMs) => new Date(nowMs).toISOString().slice(0, 10);

/** Whole days since a "yyyy-MM-dd" UTC date, the way the app counts them. Infinity if unreadable. */
export function ageInDays(generated, nowMs) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof generated === "string" ? generated : "");
  if (!match) return Infinity;
  const made = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.max(0, Math.floor((nowMs - made) / DAY_MS));
}

// ── Limits ───────────────────────────────────────────────────────────────────

export const API_VERSION = 1;
export const PLANS_PER_SET = 2;
/** How many titles from earlier days a city and vibe remembers and stays clear of: a week of plans. */
export const RECENT_TITLES = 14;

export const DEFAULT_LIMITS = {
  /** Answer within this long of the request arriving. Vercel cuts the function off at 60 s. */
  deadlineMs: 50_000,
  /** Kept back from each search's timeout, for reading the reply and saving the plans. */
  reserveMs: 2_000,
  /** A search takes 6 to 25 s. With less time than this left, starting one is likely wasted money. */
  minCallMs: 22_000,
  callTimeoutMs: 45_000,
  /** A paused search is not resumed with less time than this left. */
  minResumeMs: 1_000,
  /** Requests to Anthropic in one run: two at once, then one more to replace a bad reply. */
  callsPerRun: 3,
  /** Requests a day that may be charged, for one city and vibe. Two is the normal number. */
  dailyCalls: 4,
  /** After a failed or incomplete attempt, do not search again for this long. */
  retryGapMs: 10 * 60_000,
  /** How long the CDN keeps an incomplete or day-old answer before asking again, in seconds. */
  shortMaxAge: 600,
  /** A turn paused by the search tool is resumed at most this many times. */
  continuations: 1,
};

/**
 * How long past its day an answer may still be served, in seconds, while a new one is fetched
 * in the background or if making one fails. The app has the last word: it ignores plans older
 * than its own shelf life (Config.preloadedShelfLifeDays: 90 days, 3 for events).
 */
const STALE_SECONDS = { sundress: 30 * 86_400, finedine: 30 * 86_400, event: 86_400 };
/** How old the previous day's plans may be and still stand in when today's cannot be made, in days. */
const STAND_IN_DAYS = { sundress: 30, finedine: 30, event: 2 };
const STORE_TTL_SECONDS = 35 * 86_400;

const USAGE = "Use /api/plans?city=bangalore|mumbai|delhi&vibe=sundress|finedine|event&v=1";

// ── Making plans ─────────────────────────────────────────────────────────────

/** A search that came back, but not with a plan that can be used. */
class Unusable extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

/** One live search: the request the app would send, and the plan read from the reply. */
async function searchForPlan({ client, city, vibe, round, exclude, avoidTitles, monthYear, timeoutMs, limits, takeCall, onReply }) {
  const body = requestBody({ city, vibe, round, exclude, monthYear, avoidTitles });
  const messages = [...body.messages];
  const content = [];

  for (let leg = 0; ; leg++) {
    const timeout = timeoutMs();
    if (timeout < limits.minResumeMs) throw new Unusable("out_of_time", "no time left to finish the search");
    if (!takeCall()) throw new Unusable(leg === 0 ? "out_of_budget" : "paused", "no requests left for this run");
    // No retries inside the SDK: a retry would run past the function's own deadline. The
    // caller decides whether there is time for another search.
    const message = await client.messages.create({ ...body, messages }, { timeout, maxRetries: 0 });
    onReply(message.usage);

    if (message.stop_reason === "refusal") {
      throw new Unusable("refusal", `the model declined (${message.stop_details?.category ?? "no category"})`);
    }
    content.push(...message.content);
    if (message.stop_reason !== "pause_turn") break;
    // The search tool paused a long turn: send it back as it is and the API carries on.
    if (leg >= limits.continuations) throw new Unusable("paused", "the search did not finish");
    messages.push({ role: "assistant", content: message.content });
  }

  let plan;
  try {
    plan = planFromMessage({ content }, city.name);
  } catch (error) {
    if (error instanceof PlanError) throw new Unusable("unreadable", error.message);
    throw error;
  }
  const flaw = planFlaw(plan);
  if (flaw) throw new Unusable("invalid", flaw);
  return plan;
}

/** What went wrong with a search, and whether another one is worth trying right now. */
function describeFailure(error) {
  if (error instanceof Unusable) return { reason: error.reason, message: error.message, giveUp: false };
  if (error instanceof Anthropic.APIConnectionTimeoutError) return { reason: "timeout", message: "the search timed out", giveUp: false };
  if (error instanceof Anthropic.APIConnectionError) return { reason: "connection", message: "could not reach the Anthropic API", giveUp: false };
  if (error instanceof Anthropic.RateLimitError) return { reason: "rate_limited", status: 429, type: error.type ?? null, message: brief(error.message), giveUp: true };
  if (error instanceof Anthropic.APIError) {
    const overloaded = typeof error.status === "number" && error.status >= 500;
    // Anything else in the 400s (no credit, a bad key, a rejected request) will fail the same way again.
    return { reason: overloaded ? "upstream_error" : "rejected", status: error.status ?? null, type: error.type ?? null, message: brief(error.message), giveUp: !overloaded };
  }
  return { reason: "internal", message: brief(String(error?.message ?? error)), giveUp: true };
}

const brief = (text) => (text.length > 240 ? `${text.slice(0, 240)}…` : text);

// ── The handler ──────────────────────────────────────────────────────────────

/**
 * @param {object} options
 * @param {() => import("@anthropic-ai/sdk").default | null} options.getClient  the Anthropic client, or null if no key is set
 * @param {{get(key: string): Promise<unknown>, set(key: string, value: unknown, options?: {ttl?: number}): Promise<void>}} options.store
 * @param {() => number} [options.now]  the clock, in ms
 * @param {(line: string) => void} [options.log]
 * @param {Partial<typeof DEFAULT_LIMITS>} [options.limits]
 * @returns {(request: Request) => Promise<Response>}
 */
export function createPlansHandler({ getClient, store, now = Date.now, log = console.log, limits: overrides = {} }) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  /** Requests for the same city and vibe that arrive while its plans are being made share that work. */
  const underway = new Map();
  /**
   * What this copy of the function last saved, per city and vibe. The store is allowed to
   * lose things (and can be switched off); this keeps a running copy from searching again
   * for plans it has just made.
   */
  const remembered = new Map();

  const isSound = (entry, city, vibe) => isObject(entry) && entry.v === API_VERSION && entry.city === city.id && entry.vibe === vibe
    && Number.isInteger(entry.day) && [entry.tries, entry.billed, entry.lastTry].every(Number.isFinite)
    && Array.isArray(entry.plans) && entry.plans.every(isStoredPlan)
    && (entry.older === null || (isObject(entry.older) && Array.isArray(entry.older.plans) && entry.older.plans.every(isStoredPlan)));

  async function read(key, city, vibe) {
    let stored = null;
    try {
      stored = await store.get(key);
    } catch (error) {
      log(`plans: could not read the store (${brief(String(error?.message ?? error))})`);
    }
    // Whichever was saved last: usually they are the same, and then the store's is used.
    const copies = [{ entry: stored, from: "store" }, { entry: remembered.get(key), from: "memory" }]
      .filter((copy) => isSound(copy.entry, city, vibe));
    if (copies.length === 0) return { entry: null, from: null };
    const latest = copies.reduce((a, b) => (a.entry.lastTry >= b.entry.lastTry ? a : b));
    return { entry: structuredClone(latest.entry), from: latest.from };
  }

  async function write(key, entry) {
    remembered.set(key, structuredClone(entry));
    try {
      await store.set(key, entry, { ttl: STORE_TTL_SECONDS });
    } catch (error) {
      log(`plans: could not write the store (${brief(String(error?.message ?? error))})`);
    }
  }

  /** Brings the day's plans for a city and vibe up to date, searching only if that is due. */
  async function refresh(key, city, vibe) {
    const started = now();
    const today = istDay(started);

    let { entry, from } = await read(key, city, vibe);
    if (!entry || entry.day !== today) {
      // A new day. Yesterday's plans stay on hand in case today's cannot be made, and the
      // titles of the last few days so that today's plans are given other ones.
      const older = entry?.plans.length ? { generated: entry.generated, plans: entry.plans } : entry?.older ?? null;
      const titles = entry ? distinctTitles([...entry.plans.map((plan) => plan.title), ...earlierTitles(entry)], RECENT_TITLES) : [];
      entry = { v: API_VERSION, city: city.id, vibe, day: today, generated: null, plans: [], tries: 0, billed: 0, lastTry: 0, lastError: null, older, titles };
    }

    const missing = PLANS_PER_SET - entry.plans.length;
    const due = missing > 0 && entry.billed < limits.dailyCalls && started - entry.lastTry >= limits.retryGapMs;
    if (!due) return { entry, source: from ?? "store" };

    const client = getClient();
    if (!client) {
      entry.lastTry = started;
      entry.lastError = { reason: "not_configured", message: "ANTHROPIC_API_KEY is not set" };
      await write(key, entry);
      return { entry, source: "generated" };
    }

    const timeLeft = () => started + limits.deadlineMs - now();
    const usage = { input: 0, output: 0, webSearches: 0 };
    const yesterday = stopNames(entry.older?.plans ?? []);
    // Titles a new plan may not have: today's so far, the last few days', and the ones on
    // the plans bundled with the app.
    const usedTitles = () => distinctTitles([...entry.plans.map((plan) => plan.title), ...earlierTitles(entry), ...(APP_PLAN_TITLES[city.id]?.[vibe] ?? [])]);
    // Every request to Anthropic in this run comes out of this allowance, so the day's
    // ceiling holds even when searches run side by side or are resumed.
    const allowed = Math.min(limits.callsPerRun, limits.dailyCalls - entry.billed);
    let sent = 0;
    let giveUp = false;

    const attempt = async () => {
      // Each day starts two variations further along the list, and each try moves one more.
      const round = today * 2 + entry.tries;
      entry.tries += 1;
      let charged = 0;
      try {
        const plan = await searchForPlan({
          client, city, vibe, round, limits,
          exclude: [...yesterday, ...stopNames(entry.plans)],
          avoidTitles: usedTitles(),
          monthYear: monthYearIST(now()),
          timeoutMs: () => Math.min(limits.callTimeoutMs, timeLeft() - limits.reserveMs),
          takeCall() {
            if (sent >= allowed) return false;
            sent += 1;
            return true;
          },
          onReply(used) {
            charged += 1;
            usage.input += used?.input_tokens ?? 0;
            usage.output += used?.output_tokens ?? 0;
            usage.webSearches += used?.server_tool_use?.web_search_requests ?? 0;
          },
        });
        return { plan, charged };
      } catch (error) {
        const failure = describeFailure(error);
        // A request that timed out may still have run to the end and been charged.
        return { failure, charged: charged + (failure.reason === "timeout" ? 1 : 0) };
      }
    };

    const settle = ({ plan, failure, charged }) => {
      entry.billed += charged;
      if (failure) {
        entry.lastError = { reason: failure.reason, status: failure.status ?? null, type: failure.type ?? null, message: failure.message };
        giveUp ||= failure.giveUp;
        return;
      }
      if (entry.plans.length >= PLANS_PER_SET) return;
      const taken = stopNames(entry.plans).map(placeKey);
      if (plan.stops.some((stop) => taken.some((key) => samePlace(key, placeKey(stop.name))))) {
        entry.lastError = { reason: "repeat", status: null, type: null, message: "the plan repeats a place from the other plan" };
        return;
      }
      // Two searches that run side by side cannot know each other's title, and the model
      // does not always do as the request says: a plan that comes back with a title already
      // used is dropped, and searched for again like any other unusable reply.
      const title = titleKey(plan.title);
      if (title && usedTitles().some((used) => titleKey(used) === title)) {
        entry.lastError = { reason: "repeat", status: null, type: null, message: "the plan has a title that was already used" };
        return;
      }
      entry.plans.push(plan);
    };

    // The missing plans are searched for at the same time, each with a different variation.
    (await Promise.all(Array.from({ length: Math.min(missing, allowed) }, attempt))).forEach(settle);

    // Bad replies are replaced one at a time, while there is time and allowance left.
    while (entry.plans.length < PLANS_PER_SET && !giveUp && sent < allowed
      && timeLeft() >= limits.minCallMs + limits.reserveMs) {
      settle(await attempt());
    }

    entry.lastTry = now();
    if (entry.plans.length > 0) entry.generated ??= utcDate(entry.lastTry);
    if (entry.plans.length >= PLANS_PER_SET) entry.lastError = null;
    await write(key, entry);

    log(`plans: ${city.id}/${vibe} day ${today}: ${entry.plans.length}/${PLANS_PER_SET} plans after ${sent} request(s) in ${now() - started} ms, `
      + `${usage.input} in / ${usage.output} out tokens, ${usage.webSearches} web searches, ${entry.billed} charged today`
      + (entry.lastError ? `; last problem: ${entry.lastError.reason} (${entry.lastError.message})` : ""));
    return { entry, source: "generated" };
  }

  // X-Plans-Source says where the plans in the answer came from: "generated" (made for this
  // request), "store" (the Runtime Cache), "memory" (this running function's own copy) or
  // "stand-in" (an earlier day's, because today's could not be made).
  function answer({ entry, source }, city, vibe) {
    const cached = (freshSeconds) => `public, max-age=0, s-maxage=${freshSeconds}, stale-while-revalidate=${STALE_SECONDS[vibe]}, stale-if-error=${STALE_SECONDS[vibe]}`;
    const body = (generated, plans) => ({ v: API_VERSION, city: city.id, vibe, generated, plans });

    if (entry.plans.length >= PLANS_PER_SET) {
      // Complete: good until the day changes in India.
      const fresh = Math.min(86_400, Math.max(60, secondsToIstMidnight(now())));
      return reply(200, body(entry.generated, entry.plans), { "Cache-Control": cached(fresh), "X-Plans-Source": source });
    }
    if (entry.plans.length > 0) {
      // One plan so far: serve it, and let the CDN ask again soon for the other.
      return reply(200, body(entry.generated, entry.plans), { "Cache-Control": cached(limits.shortMaxAge), "X-Plans-Source": source });
    }
    const older = entry.older;
    if (older?.plans.length && ageInDays(older.generated, now()) <= STAND_IN_DAYS[vibe]) {
      return reply(200, body(older.generated, older.plans), { "Cache-Control": cached(limits.shortMaxAge), "X-Plans-Source": "stand-in" });
    }
    return reply(502, { error: "No plans available right now", reason: entry.lastError?.reason ?? "unknown", detail: entry.lastError ?? null }, { "Cache-Control": "no-store" });
  }

  return async function handlePlans(request) {
    if (request.method !== "GET") return reply(405, { error: "Method not allowed" }, { Allow: "GET", "Cache-Control": "no-store" });

    // Only the one exact spelling of each address is answered, so that every caller shares
    // the same cached copy and nothing in the address can reach the prompt.
    let search = null;
    try {
      search = new URL(request.url, "http://localhost").search;
    } catch { /* falls through to the 400 below */ }
    const match = /^\?city=([a-z]+)&vibe=([a-z]+)&v=1$/.exec(search ?? "");
    const city = match && CITIES.find((candidate) => candidate.id === match[1]);
    const vibe = match && VIBES.find((candidate) => candidate === match[2]);
    if (!city || !vibe) return reply(400, { error: USAGE }, { "Cache-Control": "no-store" });

    const key = `plans:v${API_VERSION}:${city.id}:${vibe}`;
    let work = underway.get(key);
    if (!work) {
      work = refresh(key, city, vibe).finally(() => underway.delete(key));
      underway.set(key, work);
    }

    try {
      return answer(await work, city, vibe);
    } catch (error) {
      log(`plans: ${city.id}/${vibe} failed unexpectedly: ${error?.stack ?? error}`);
      return reply(500, { error: "Something went wrong making plans" }, { "Cache-Control": "no-store" });
    }
  };
}

function reply(status, body, headers) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
}
