// Tests for the ready-made plans endpoint (server/plans.js). Run with: npm test
//
// Nothing here reaches the network or spends credits. The handler is given the real
// Anthropic SDK client, with its `fetch` replaced by a script of replies, so what is
// checked is the request the SDK would really send and the errors it would really raise.

import test from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { CITIES, VIBES, VARIATIONS, APP_PLAN_TITLES } from "../server/catalog.js";
import {
  createPlansHandler, requestBody, buildPrompt, monthYearIST, planFromMessage, planFlaw, placeKey, samePlace, titleKey, ageInDays,
  PlanError, MODEL, MAX_TOKENS, EFFORT, WEB_SEARCH_TOOL, RECENT_TITLES,
} from "../server/plans.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

const NOON_IST = Date.UTC(2026, 11, 8, 6, 30); // 8 December 2026, 12:00 in India
const MINUTE = 60_000;
const DAY = 86_400_000;
const istDay = (ms) => Math.floor((ms + 5.5 * 3_600_000) / DAY);
const bangalore = CITIES.find((city) => city.id === "bangalore");

/** A plan whose places are all named after `tag`, so plans with different tags never share a place. */
function plan(tag, overrides = {}) {
  return {
    title: `Plan ${tag}`,
    summary: `Summary ${tag}`,
    stops: [
      { emoji: "☕", name: `${tag} Cafe, Indiranagar`, time: "11:00 AM", description: `Coffee at ${tag}.`, tip: "Go early", cost: "₹800-1200" },
      { emoji: "🌳", name: `${tag} Park, Domlur`, time: "1:00 PM", description: `A walk at ${tag}.`, tip: "Carry water", cost: "Free" },
      { emoji: "📚", name: `${tag} Books, Church Street`, time: "3:00 PM", description: `Books at ${tag}.`, tip: "Check upstairs", cost: "₹300-600" },
      { emoji: "🌅", name: `${tag} Viewpoint, Ulsoor`, time: "5:30 PM", description: `Sunset at ${tag}.`, tip: "North bank", cost: "₹100-200" },
    ],
    total_budget: "₹1200-2000",
    what_to_wear: "Light linen",
    playlist_mood: `mood ${tag}`,
    ...overrides,
  };
}

const names = (...plans) => plans.flatMap((p) => p.stops.map((stop) => stop.name));

/** A Messages API reply in the shape Claude Sonnet 5.5 with web search returns. */
function message(content, extra = {}) {
  return {
    id: "msg_test", type: "message", role: "assistant", model: MODEL,
    content, stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 9000, output_tokens: 600, server_tool_use: { web_search_requests: 1 } },
    ...extra,
  };
}
const searched = [
  { type: "thinking", thinking: "", signature: "sig" },
  { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "cafes" } },
  { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", url: "https://example.com", title: "t", encrypted_content: "e", page_age: null }] },
];
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_test" } });

// What the fake API can do with a request.
const says = (planObject) => () => json(200, message([...searched, { type: "text", text: JSON.stringify(planObject) }]));
const saysText = (text) => () => json(200, message([...searched, { type: "text", text }]));
const fails = (status, type, text) => () => json(status, { type: "error", error: { type, message: text }, request_id: "req_test" });
const refuses = () => () => json(200, message([], { stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms", explanation: "declined" } }));
const hangs = () => (_call, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener("abort", () => reject(init.signal.reason ?? new DOMException("This operation was aborted", "AbortError")));
});

/** Which search variation a request asked for (its place in the list for that city and vibe). */
function variationOf(call, cityID = "bangalore", vibe = "sundress") {
  const text = call.body.messages[0].content;
  return VARIATIONS[cityID][vibe].findIndex((variation) => text.includes(`"${variation.focus} `));
}

/**
 * A handler wired to a fake Anthropic API and an in-memory store.
 * `respond(call)` is asked what to do with each request; call.n counts from 0.
 */
function setup({ respond, at = NOON_IST, limits, store, hasKey = true } = {}) {
  const calls = [];
  const state = { now: at, respond, realClock: false };
  const client = new Anthropic({
    apiKey: "test-key",
    async fetch(url, init) {
      const call = { n: calls.length, url: String(url), method: init.method, body: JSON.parse(init.body) };
      calls.push(call);
      return state.respond(call)(call, init);
    },
  });
  const kept = store ?? new Map();
  const logs = [];
  const handler = createPlansHandler({
    getClient: () => (hasKey ? client : null),
    store: {
      async get(key) { return kept.has(key) ? JSON.parse(kept.get(key)) : null; },
      async set(key, value) { kept.set(key, JSON.stringify(value)); },
    },
    now: () => (state.realClock ? Date.now() : state.now),
    log: (line) => logs.push(line),
    limits,
  });
  return {
    calls, logs, state, kept,
    entry: (cityID = "bangalore", vibe = "sundress") => JSON.parse(kept.get(`plans:v1:${cityID}:${vibe}`) ?? "null"),
    async get(query = "?city=bangalore&vibe=sundress&v=1", init) {
      const response = await handler(new Request(`https://www.farzidate.com/api/plans${query}`, init));
      return { status: response.status, headers: response.headers, body: await response.json() };
    },
  };
}

/** Replies with a different good plan to every request: "P0", "P1", ... */
const alwaysGood = (call) => says(plan(`P${call.n}`));

/** The titles a request says are taken, in the order it gives them ([] when it has no such line). */
function titlesTaken(call) {
  const line = (call.body ?? call).messages[0].content.split("\n").at(-1);
  const start = "The title must be new. Do not use any of these titles, or a small variation of one: ";
  if (!line.startsWith(start)) return [];
  assert.ok(line.endsWith('".'), line);
  return line.slice(start.length + 1, -2).split('"; "');
}
const bundledTitles = APP_PLAN_TITLES.bangalore.sundress;

// ── The request sent to Anthropic ────────────────────────────────────────────

test("the first request of the day makes two searches: the app's request, plus the titles that are taken", async () => {
  const site = setup({ respond: alwaysGood });
  const result = await site.get();

  assert.equal(result.status, 200);
  assert.equal(site.calls.length, 2);
  const day = istDay(NOON_IST);
  const monthYear = "December 2026";
  const rounds = [0, 1].map((n) => ({ city: bangalore, vibe: "sundress", round: day * 2 + n, exclude: [], monthYear }));
  const expected = rounds.map((round) => requestBody({ ...round, avoidTitles: bundledTitles }));
  // The two searches start together, so match them up by what they ask for.
  const byContent = (a, b) => a.messages[0].content.localeCompare(b.messages[0].content);
  const sent = site.calls.map((call) => call.body).sort(byContent);
  assert.deepEqual(sent, expected.sort(byContent));
  for (const call of site.calls) {
    assert.equal(call.method.toUpperCase(), "POST");
    assert.ok(call.url.endsWith("/v1/messages"), call.url);
  }

  // All it adds to the app's own request is one last line, naming the titles of the plans
  // bundled with the app.
  const titleLine = '\nThe title must be new. Do not use any of these titles, or a small variation of one: "Brunch, Blooms & Golden Hour"; "Gardens, Heritage and Golden Hour".';
  const plain = rounds.map((round) => requestBody(round)).sort(byContent);
  for (const [i, body] of sent.entries()) {
    assert.deepEqual({ ...body, messages: null }, { ...plain[i], messages: null });
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0].content, plain[i].messages[0].content + titleLine);
  }
});

test("without titles to avoid, the request ends with the app's reply format", () => {
  const plain = requestBody({ city: bangalore, vibe: "sundress", round: 0, exclude: [], monthYear: "December 2026" });
  assert.ok(plain.messages[0].content.endsWith('write each name as "Place, Area" with nothing in brackets.'));
  assert.deepEqual(requestBody({ city: bangalore, vibe: "sundress", round: 0, exclude: [], monthYear: "December 2026", avoidTitles: ["", "  ", "\n"] }), plain);
  assert.deepEqual(titlesTaken(plain), []);
});

test("titles are quoted safely: one line each, no double quotes, not too long", () => {
  const body = requestBody({
    city: bangalore, vibe: "sundress", round: 0, exclude: [], monthYear: "December 2026",
    avoidTitles: ['Say "Yes" to Sunsets', "Two\nLines “Quoted”", `${"long ".repeat(40)}title`, "Café & Canvas"],
  });
  const taken = titlesTaken(body);
  assert.deepEqual([taken[0], taken[1], taken[3]], ["Say 'Yes' to Sunsets", "Two Lines 'Quoted'", "Café & Canvas"]);
  assert.equal(taken[2], "long ".repeat(16).trim());
  assert.equal(body.messages[0].content.split("\n").at(-1).split('"').length, 2 * taken.length + 1, "no stray quote marks");
});

test("the request carries the app's settings and nothing else", () => {
  const body = requestBody({ city: bangalore, vibe: "sundress", round: 0, exclude: [], monthYear: "December 2026" });
  assert.deepEqual(Object.keys(body).sort(), ["max_tokens", "messages", "model", "output_config", "system", "tools"]);
  assert.equal(body.model, MODEL);
  assert.equal(body.max_tokens, MAX_TOKENS);
  assert.deepEqual(body.output_config, { effort: EFFORT });
  assert.deepEqual(body.tools, [{ type: WEB_SEARCH_TOOL, name: "web_search" }]);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, "user");
  assert.match(body.system, /^You are a date planner for Bangalore, India\./);
});

test("each search uses a different variation, and the pair moves on every day", async () => {
  const seen = [];
  for (const dayOffset of [0, 1, 2]) {
    const site = setup({ respond: alwaysGood, at: NOON_IST + dayOffset * DAY });
    await site.get();
    seen.push(site.calls.map((call) => variationOf(call)).sort());
  }
  const count = VARIATIONS.bangalore.sundress.length;
  const first = (istDay(NOON_IST) * 2) % count;
  assert.deepEqual(seen, [0, 2, 4].map((step) => [(first + step) % count, (first + step + 1) % count].sort()));
});

test("prompts: avoid list, variation wrap-around, and the month in event searches", () => {
  const sundress = buildPrompt({ city: bangalore, vibe: "sundress", round: 6, exclude: [], monthYear: "x" });
  assert.equal(sundress, 'Search for "hidden gem cafés and bakeries Indiranagar, Koramangala, Jayanagar Bangalore" and plan a casual romantic daytime date. Aesthetic interiors, Instagram-worthy. Include a quiet park nearby. Give 4 stops: café/brunch, scenic walk, activity, golden-hour spot. Real Bangalore places only.');
  const avoiding = buildPrompt({ city: bangalore, vibe: "finedine", round: 1, exclude: ["Toit, Indiranagar", "Sample Park"], monthYear: "x" });
  assert.ok(avoiding.includes(" Include scenic drive route. AVOID: Toit, Indiranagar, Sample Park. Give 4 stops: cocktails,"), avoiding);
  const event = buildPrompt({ city: CITIES.find((c) => c.id === "delhi"), vibe: "event", round: 0, exclude: [], monthYear: "January 2027" });
  assert.ok(event.startsWith('Search for "live music and Sufi nights Delhi January 2027" and plan a date around it.'), event);
});

test("the month is India's, not the server's", () => {
  assert.equal(monthYearIST(Date.UTC(2026, 11, 31, 18, 29)), "December 2026"); // 23:59 on 31 December in India
  assert.equal(monthYearIST(Date.UTC(2026, 11, 31, 18, 30)), "January 2027"); // midnight in India
  assert.equal(monthYearIST(Date.UTC(2027, 1, 28, 20, 0)), "March 2027");
});

// ── The answer ───────────────────────────────────────────────────────────────

test("answers with two plans, their date, and a cache life that ends at midnight in India", async () => {
  const site = setup({ respond: alwaysGood });
  const { status, headers, body } = await site.get();

  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ["v", "city", "vibe", "generated", "plans"]);
  assert.deepEqual({ v: body.v, city: body.city, vibe: body.vibe, generated: body.generated }, { v: 1, city: "bangalore", vibe: "sundress", generated: "2026-12-08" });
  assert.equal(body.plans.length, 2);
  assert.deepEqual(body.plans.map((p) => p.title).sort(), ["Plan P0", "Plan P1"]);
  assert.deepEqual(body.plans.find((p) => p.title === "Plan P0"), plan("P0"));
  assert.equal(headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(headers.get("cache-control"), "public, max-age=0, s-maxage=43200, stale-while-revalidate=2592000, stale-if-error=2592000");
  assert.equal(headers.get("x-plans-source"), "generated");
});

test("event plans may only be served a day past their own", async () => {
  const site = setup({ respond: alwaysGood });
  const { status, headers } = await site.get("?city=mumbai&vibe=event&v=1");
  assert.equal(status, 200);
  assert.equal(headers.get("cache-control"), "public, max-age=0, s-maxage=43200, stale-while-revalidate=86400, stale-if-error=86400");
  assert.ok(site.calls.every((call) => call.body.messages[0].content.includes("Mumbai December 2026")));
});

test("just before midnight the cache life is short, never zero", async () => {
  const site = setup({ respond: alwaysGood, at: Date.UTC(2026, 11, 8, 18, 29, 45) }); // 23:59:45 in India
  const { headers } = await site.get();
  assert.match(headers.get("cache-control"), /s-maxage=60,/);
});

test("every city and vibe is answered", async () => {
  const site = setup({ respond: alwaysGood });
  for (const city of CITIES) {
    for (const vibe of VIBES) {
      const { status, body } = await site.get(`?city=${city.id}&vibe=${vibe}&v=1`);
      assert.equal(status, 200, `${city.id}/${vibe}`);
      assert.equal(body.plans.length, 2, `${city.id}/${vibe}`);
    }
  }
  assert.equal(site.calls.length, 18);
});

// ── Searching once a day ─────────────────────────────────────────────────────

test("a second request the same day costs nothing", async () => {
  const site = setup({ respond: alwaysGood });
  const first = await site.get();
  site.state.now += 3 * 60 * MINUTE;
  const second = await site.get();

  assert.equal(site.calls.length, 2);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("x-plans-source"), "store");
  assert.match(second.headers.get("cache-control"), /s-maxage=32400,/); // nine hours left of the day
});

test("another copy of the function reuses the stored plans", async () => {
  const shared = new Map();
  const one = setup({ respond: alwaysGood, store: shared });
  const first = await one.get();
  const two = setup({ respond: alwaysGood, store: shared });
  const second = await two.get();

  assert.equal(two.calls.length, 0);
  assert.deepEqual(second.body, first.body);
});

test("requests that arrive together share one pair of searches", async () => {
  const site = setup({ respond: alwaysGood });
  const results = await Promise.all([site.get(), site.get(), site.get()]);

  assert.equal(site.calls.length, 2);
  for (const result of results) assert.deepEqual(result.body, results[0].body);
  // A different city and vibe is its own work.
  await Promise.all([site.get("?city=delhi&vibe=finedine&v=1"), site.get("?city=delhi&vibe=finedine&v=1")]);
  assert.equal(site.calls.length, 4);
});

test("the next day new plans are made, avoiding yesterday's places", async () => {
  const site = setup({ respond: alwaysGood });
  const monday = await site.get();
  site.state.now += DAY;
  const tuesday = await site.get();

  assert.equal(site.calls.length, 4);
  assert.equal(tuesday.body.generated, "2026-12-09");
  assert.deepEqual(tuesday.body.plans.map((p) => p.title).sort(), ["Plan P2", "Plan P3"]);
  for (const call of site.calls.slice(2)) {
    assert.ok(call.body.messages[0].content.includes(` AVOID: ${names(...monday.body.plans).join(", ")}.`), call.body.messages[0].content);
  }
  assert.deepEqual(site.entry().older, { generated: "2026-12-08", plans: monday.body.plans });
});

// ── Titles ───────────────────────────────────────────────────────────────────
// Left alone, the model comes back to the same few titles ("Brunch, Blooms and Golden
// Hour" three times in the first six Bangalore plans), which reads as the same plan again.

test("the next day's searches are told which titles are taken: yesterday's, then the app's own", async () => {
  const site = setup({ respond: alwaysGood });
  const monday = await site.get();
  site.state.now += DAY;
  await site.get();

  const mondayTitles = monday.body.plans.map((p) => p.title);
  for (const call of site.calls.slice(2)) assert.deepEqual(titlesTaken(call), [...mondayTitles, ...bundledTitles]);
  assert.deepEqual(site.entry().titles, mondayTitles);
});

test("a plan with one of yesterday's titles is replaced", async () => {
  const site = setup({ respond: alwaysGood });
  await site.get(); // Plan P0 and Plan P1
  site.state.now += DAY;
  // The same title, written a little differently.
  site.state.respond = (call) => says(call.n === 2 ? plan("Q", { title: "plan  p0!" }) : plan(`P${call.n}`));
  const tuesday = await site.get();

  assert.equal(site.calls.length, 5);
  assert.deepEqual(tuesday.body.plans.map((p) => p.title), ["Plan P3", "Plan P4"]);
  assert.equal(titlesTaken(site.calls[4])[0], "Plan P3", "the replacement is told the title of the plan in hand");
  assert.equal(site.entry().lastError, null);
  assert.equal(site.entry().billed, 3);
});

test("two plans made together with the same title: the second is replaced", async () => {
  const replies = [plan("A", { title: "Brunch & Blooms" }), plan("B", { title: "BRUNCH AND BLOOMS" }), plan("C")];
  const site = setup({ respond: (call) => says(replies[call.n]) });
  const { body } = await site.get();

  assert.equal(site.calls.length, 3);
  assert.deepEqual(body.plans.map((p) => p.title), ["Brunch & Blooms", "Plan C"]);
  assert.deepEqual(titlesTaken(site.calls[2]), ["Brunch & Blooms", ...bundledTitles]);
});

test("a plan with the title of one bundled with the app is replaced", async () => {
  // The app's Bangalore plans include "Brunch, Blooms & Golden Hour".
  const respond = (call) => says(call.n === 0 ? plan("A", { title: "Brunch, Blooms and Golden Hour" }) : plan(`P${call.n}`));
  const site = setup({ respond });
  const { body } = await site.get();
  assert.equal(site.calls.length, 3);
  assert.deepEqual(body.plans.map((p) => p.title), ["Plan P1", "Plan P2"]);

  // The app's Mumbai plans have other titles, so there this one is free.
  const mumbai = setup({ respond });
  const elsewhere = await mumbai.get("?city=mumbai&vibe=sundress&v=1");
  assert.equal(mumbai.calls.length, 2);
  assert.deepEqual(elsewhere.body.plans.map((p) => p.title), ["Brunch, Blooms and Golden Hour", "Plan P1"]);
  assert.deepEqual(titlesTaken(mumbai.calls[0]), APP_PLAN_TITLES.mumbai.sundress);
});

test("titles are remembered for a week of plans, newest first", async () => {
  const site = setup({ respond: alwaysGood });
  const days = [];
  for (let day = 0; day < 9; day++) {
    days.push((await site.get()).body.plans.map((p) => p.title));
    site.state.now += DAY;
  }

  // On the ninth day: the seven days before it, and no further back.
  const remembered = days.slice(1, 8).reverse().flat();
  assert.equal(remembered.length, RECENT_TITLES);
  assert.deepEqual(site.entry().titles, remembered);
  for (const call of site.calls.slice(-2)) assert.deepEqual(titlesTaken(call), [...remembered, ...bundledTitles]);
  assert.ok(!remembered.includes(days[0][0]) && !remembered.includes(days[0][1]));
});

test("a day with no plans does not lose the titles", async () => {
  const site = setup({ respond: alwaysGood });
  const monday = (await site.get()).body.plans.map((p) => p.title);
  site.state.now += DAY;
  site.state.respond = () => fails(529, "overloaded_error", "Overloaded");
  await site.get(); // Tuesday: nothing could be made
  site.state.now += DAY;
  site.state.respond = alwaysGood;
  await site.get();

  for (const call of site.calls.slice(-2)) assert.deepEqual(titlesTaken(call), [...monday, ...bundledTitles]);
});

test("an entry saved before titles were kept still hands on the titles it knows", async () => {
  const yesterday = istDay(NOON_IST) - 1;
  const saved = {
    v: 1, city: "bangalore", vibe: "sundress", day: yesterday, generated: "2026-12-07", plans: [plan("A"), plan("B")],
    tries: 2, billed: 2, lastTry: NOON_IST - DAY, lastError: null, older: { generated: "2026-12-06", plans: [plan("C"), plan("D")] },
  };
  const key = "plans:v1:bangalore:sundress";
  const site = setup({ respond: alwaysGood, store: new Map([[key, JSON.stringify(saved)]]) });
  const { body } = await site.get();

  assert.equal(body.plans.length, 2);
  assert.equal(site.calls.length, 2);
  for (const call of site.calls) assert.deepEqual(titlesTaken(call), ["Plan A", "Plan B", "Plan C", "Plan D", ...bundledTitles]);
  assert.deepEqual(site.entry().titles, ["Plan A", "Plan B", "Plan C", "Plan D"]);

  // One saved today with a single plan: the other is searched for, clear of the first one's title.
  const partial = {
    ...saved, day: yesterday + 1, generated: "2026-12-08", plans: [plan("A")], tries: 3, billed: 3, lastTry: NOON_IST - 20 * MINUTE,
    lastError: { reason: "unreadable", status: null, type: null, message: "Parse failed" },
  };
  const topUp = setup({ respond: alwaysGood, store: new Map([[key, JSON.stringify(partial)]]) });
  assert.equal((await topUp.get()).body.plans.length, 2);
  assert.equal(topUp.calls.length, 1);
  assert.deepEqual(titlesTaken(topUp.calls[0]), ["Plan A", "Plan C", "Plan D", ...bundledTitles]);

  // And one saved today with both plans is served as it is.
  const complete = { ...saved, day: yesterday + 1, generated: "2026-12-08", lastTry: NOON_IST - 20 * MINUTE };
  const served = setup({ respond: alwaysGood, store: new Map([[key, JSON.stringify(complete)]]) });
  assert.deepEqual((await served.get()).body.plans, [plan("A"), plan("B")]);
  assert.equal(served.calls.length, 0);
});

test("a damaged list of titles is put up with: no plans are made again because of it", async () => {
  const today = istDay(NOON_IST);
  const key = "plans:v1:bangalore:sundress";
  const entry = {
    v: 1, city: "bangalore", vibe: "sundress", day: today, generated: "2026-12-08", plans: [plan("A"), plan("B")],
    tries: 2, billed: 2, lastTry: NOON_IST - 60 * MINUTE, lastError: null, older: null,
  };
  for (const titles of ["oops", 7, { 0: "Plan Z" }, [7, null, "Plan Z", { title: "x" }]]) {
    const site = setup({ respond: alwaysGood, store: new Map([[key, JSON.stringify({ ...entry, titles })]]) });
    assert.deepEqual((await site.get()).body.plans, [plan("A"), plan("B")], JSON.stringify(titles));
    assert.equal(site.calls.length, 0, JSON.stringify(titles));
  }

  // The next day, whatever in it is a title is still used.
  const old = { ...entry, day: today - 1, generated: "2026-12-07", lastTry: NOON_IST - DAY, titles: [7, null, "Plan Z", { title: "x" }] };
  const site = setup({ respond: alwaysGood, store: new Map([[key, JSON.stringify(old)]]) });
  await site.get();
  for (const call of site.calls) assert.deepEqual(titlesTaken(call), ["Plan A", "Plan B", "Plan Z", ...bundledTitles]);
  assert.deepEqual(site.entry().titles, ["Plan A", "Plan B", "Plan Z"]);
});

test("a title with no letters in it is never counted as a repeat", async () => {
  const site = setup({ respond: (call) => says(plan(`P${call.n}`, { title: "❤️ ✨" })) });
  const { body } = await site.get();
  assert.equal(site.calls.length, 2);
  assert.equal(body.plans.length, 2);
});

test("a title the model will not let go of costs four searches in a day, and no more", async () => {
  const site = setup({ respond: (call) => says(plan(`P${call.n}`, { title: "Golden Hour" })) });
  const first = await site.get();

  assert.deepEqual(first.body.plans.map((p) => p.title), ["Golden Hour"]);
  assert.equal(site.calls.length, 3);
  assert.equal(site.entry().lastError.reason, "repeat");
  assert.match(first.headers.get("cache-control"), /s-maxage=600,/);
  for (let hour = 1; hour <= 6; hour++) {
    site.state.now += 60 * MINUTE;
    assert.equal((await site.get()).body.plans.length, 1);
  }
  assert.equal(site.calls.length, 4);
  assert.equal(site.entry().billed, 4);
});

test("the app's bundled titles are listed for every city and vibe", () => {
  for (const city of CITIES) {
    for (const vibe of VIBES) {
      const titles = APP_PLAN_TITLES[city.id]?.[vibe];
      assert.ok(Array.isArray(titles) && titles.length > 0, `${city.id}/${vibe}`);
      for (const title of titles) assert.ok(titleKey(title), `${city.id}/${vibe}: ${title}`);
    }
  }
  assert.deepEqual(Object.keys(APP_PLAN_TITLES), CITIES.map((city) => city.id));
});

// ── Replies that cannot be used ──────────────────────────────────────────────

const unusable = {
  "prose instead of a plan": saysText("Sorry, I couldn't find anything suitable tonight."),
  "five stops": says(plan("X", { stops: [...plan("X").stops, plan("Y").stops[0]] })),
  "three stops": says(plan("X", { stops: plan("X").stops.slice(0, 3) })),
  "stops out of time order": says(plan("X", { stops: [plan("X").stops[1], plan("X").stops[0], plan("X").stops[2], plan("X").stops[3]] })),
  "a stop without a name": says(plan("X", { stops: plan("X").stops.map((stop, i) => (i === 2 ? { ...stop, name: "" } : stop)) })),
  "a refusal": refuses(),
  "a cut-off reply": () => json(200, message([...searched, { type: "text", text: JSON.stringify(plan("X")).slice(0, 200) }], { stop_reason: "max_tokens" })),
  "an overloaded API": fails(529, "overloaded_error", "Overloaded"),
  "a server error": fails(500, "api_error", "Internal server error"),
};

for (const [what, bad] of Object.entries(unusable)) {
  test(`${what} is replaced by another search`, async () => {
    const site = setup({ respond: (call) => (call.n === 0 ? bad : says(plan(`P${call.n}`))) });
    const { status, body, headers } = await site.get();

    assert.equal(status, 200);
    assert.equal(site.calls.length, 3);
    assert.deepEqual(body.plans.map((p) => p.title).sort(), ["Plan P1", "Plan P2"]);
    assert.match(headers.get("cache-control"), /s-maxage=43200,/);
    // The replacement moves on to the next variation and avoids the plan already in hand.
    const day = istDay(NOON_IST);
    const count = VARIATIONS.bangalore.sundress.length;
    assert.equal(variationOf(site.calls[2]), (day * 2 + 2) % count);
    assert.ok(site.calls[2].body.messages[0].content.includes(` AVOID: ${names(plan("P1")).join(", ")}.`));
    assert.equal(site.entry().lastError, null);
  });
}

test("a plan that repeats a place from the other plan is replaced", async () => {
  const repeat = plan("B", { stops: [plan("A").stops[0], ...plan("B").stops.slice(1)] });
  // The same place written a little differently still counts.
  repeat.stops[0] = { ...repeat.stops[0], name: "A  CAFÉ, Koramangala".replace("É", "E") };
  const site = setup({ respond: (call) => says([plan("A"), repeat, plan("C")][call.n]) });
  const { body } = await site.get();

  assert.equal(site.calls.length, 3);
  assert.deepEqual(body.plans.map((p) => p.title), ["Plan A", "Plan C"]);
});

test("so is one that ends at the same landmark under a longer name", async () => {
  const first = plan("A");
  first.stops[3] = { ...first.stops[3], name: "India Gate, Central Delhi" };
  const second = plan("B");
  second.stops[3] = { ...second.stops[3], name: "India Gate Lawns, Rajpath" };
  const site = setup({ respond: (call) => says([first, second, plan("C")][call.n]) });
  const { body } = await site.get("?city=delhi&vibe=event&v=1");

  assert.equal(site.calls.length, 3);
  assert.deepEqual(body.plans.map((p) => p.title), ["Plan A", "Plan C"]);
  assert.ok(site.calls[2].body.messages[0].content.includes("India Gate, Central Delhi"), "the replacement is told to avoid it");
});

test("a search paused by the search tool is resumed, and the whole turn is read", async () => {
  const paused = [...searched, { type: "text", text: "Let me look for more." }];
  const site = setup({
    respond: (call) => {
      if (call.n === 0) return () => json(200, message(paused, { stop_reason: "pause_turn" }));
      return says(plan(`P${call.n}`));
    },
  });
  const { status, body } = await site.get();

  assert.equal(status, 200);
  assert.equal(body.plans.length, 2);
  assert.equal(site.calls.length, 3);
  const resumed = site.calls.find((call) => call.body.messages.length === 2);
  assert.ok(resumed, "one request continues the paused turn");
  assert.deepEqual(resumed.body.messages[0], site.calls[0].body.messages[0]);
  assert.deepEqual(resumed.body.messages[1], { role: "assistant", content: paused });
  assert.equal(site.entry().billed, 3);
});

test("a search that keeps pausing is given up on", async () => {
  const site = setup({
    respond: (call) => (variationOf(call) === (istDay(NOON_IST) * 2) % 6
      ? () => json(200, message(searched, { stop_reason: "pause_turn" }))
      : says(plan(`P${call.n}`))),
  });
  const { body, headers } = await site.get();
  assert.equal(body.plans.length, 1);
  assert.equal(site.calls.filter((call) => call.body.messages.length > 1).length, 1); // resumed once, then dropped
  assert.equal(site.calls.length, 3);
  assert.equal(site.entry().billed, 3);
  assert.equal(site.entry().lastError.reason, "paused");
  assert.match(headers.get("cache-control"), /s-maxage=600,/);

  // Later, the missing plan is searched for with the next variation.
  site.state.now += 11 * MINUTE;
  const later = await site.get();
  assert.equal(later.body.plans.length, 2);
  assert.equal(site.calls.length, 4);
});

test("resuming a paused search comes out of the same allowance as new searches", async () => {
  // Every search pauses and never finishes: three requests are sent, not four.
  const site = setup({ respond: () => () => json(200, message(searched, { stop_reason: "pause_turn" })) });
  const { status, body } = await site.get();
  assert.equal(status, 502);
  assert.equal(body.reason, "paused");
  assert.equal(site.calls.length, 3);
  assert.equal(site.entry().billed, 3);

  // The last of the day's four, and no more.
  site.state.now += 11 * MINUTE;
  await site.get();
  assert.equal(site.calls.length, 4);
  site.state.now += 11 * MINUTE;
  await site.get();
  assert.equal(site.calls.length, 4);
  assert.equal(site.entry().billed, 4);
});

// ── Running out of luck ──────────────────────────────────────────────────────

test("with one good plan it serves that one, then fetches the other later", async () => {
  let healthy = false;
  const site = setup({ respond: (call) => (call.n === 0 || healthy ? says(plan(`P${call.n}`)) : saysText("nothing")) });

  const first = await site.get();
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.plans.map((p) => p.title), ["Plan P0"]);
  assert.equal(site.calls.length, 3); // two together, then one replacement
  assert.match(first.headers.get("cache-control"), /s-maxage=600,/);
  assert.equal(site.entry().lastError.reason, "unreadable");

  // Soon after: nothing is searched again yet.
  site.state.now += 5 * MINUTE;
  const second = await site.get();
  assert.equal(site.calls.length, 3);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("x-plans-source"), "store");

  // Later: only the missing plan is searched for.
  healthy = true;
  site.state.now += 6 * MINUTE;
  const third = await site.get();
  assert.equal(site.calls.length, 4);
  assert.deepEqual(third.body.plans.map((p) => p.title), ["Plan P0", "Plan P3"]);
  assert.ok(site.calls[3].body.messages[0].content.includes(` AVOID: ${names(plan("P0")).join(", ")}.`));
  assert.match(third.headers.get("cache-control"), /s-maxage=\d{5},/);
  assert.equal(third.body.generated, "2026-12-08");
});

test("with nothing usable it says so, and stops searching after four tries in a day", async () => {
  const site = setup({ respond: () => saysText("nothing") });

  const first = await site.get();
  assert.equal(first.status, 502);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.body.reason, "unreadable");
  assert.equal(site.calls.length, 3);

  await site.get(); // inside the pause after a failure
  assert.equal(site.calls.length, 3);

  site.state.now += 11 * MINUTE;
  assert.equal((await site.get()).status, 502);
  assert.equal(site.calls.length, 4);

  for (let hour = 1; hour <= 6; hour++) {
    site.state.now += 60 * MINUTE;
    assert.equal((await site.get()).status, 502);
  }
  assert.equal(site.calls.length, 4, "no more than four searches in the day");
  assert.equal(site.entry().billed, 4);

  // The next day it may try again.
  site.state.now += DAY;
  site.state.respond = alwaysGood;
  assert.equal((await site.get()).status, 200);
  assert.equal(site.calls.length, 6);
});

test("the day's limit holds across all nine cities and vibes", async () => {
  const site = setup({ respond: () => saysText("nothing") });
  for (let round = 0; round < 12; round++) {
    for (const city of CITIES) for (const vibe of VIBES) await site.get(`?city=${city.id}&vibe=${vibe}&v=1`);
    site.state.now += 61 * MINUTE;
  }
  assert.equal(site.calls.length, 9 * 4);
});

test("when today's plans cannot be made, yesterday's stand in", async () => {
  const site = setup({ respond: alwaysGood });
  const monday = await site.get();

  site.state.now += DAY;
  site.state.respond = () => fails(529, "overloaded_error", "Overloaded");
  const tuesday = await site.get();

  assert.equal(tuesday.status, 200);
  assert.deepEqual(tuesday.body, monday.body); // still dated Monday, so the app can judge its age
  assert.equal(tuesday.headers.get("x-plans-source"), "stand-in");
  assert.match(tuesday.headers.get("cache-control"), /s-maxage=600,/);
  assert.equal(site.entry().billed, 0, "failed requests are not counted as searches");

  // Once the API recovers, the next try makes today's plans.
  site.state.now += 11 * MINUTE;
  site.state.respond = alwaysGood;
  const later = await site.get();
  assert.equal(later.body.generated, "2026-12-09");
  assert.equal(later.headers.get("x-plans-source"), "generated");
});

test("event plans stand in for two days at most; café plans for a month", async () => {
  for (const [vibe, daysLater, expected] of [["event", 2, 200], ["event", 3, 502], ["sundress", 30, 200], ["sundress", 31, 502]]) {
    const site = setup({ respond: alwaysGood });
    await site.get(`?city=delhi&vibe=${vibe}&v=1`);
    site.state.now += daysLater * DAY;
    site.state.respond = () => fails(500, "api_error", "Internal server error");
    const result = await site.get(`?city=delhi&vibe=${vibe}&v=1`);
    assert.equal(result.status, expected, `${vibe} after ${daysLater} days`);
  }
});

test("out of credit: it stops at once and reports why", async () => {
  const text = "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
  const site = setup({ respond: () => fails(400, "invalid_request_error", text) });
  const { status, body, headers } = await site.get();

  assert.equal(status, 502);
  assert.equal(site.calls.length, 2, "no replacement searches after a rejected request");
  assert.equal(body.error, "No plans available right now");
  assert.equal(body.reason, "rejected");
  assert.equal(body.detail.status, 400);
  assert.equal(body.detail.type, "invalid_request_error");
  assert.ok(body.detail.message.includes("credit balance is too low"), body.detail.message);
  assert.equal(headers.get("cache-control"), "no-store");
  assert.equal(site.entry().billed, 0);

  await site.get();
  assert.equal(site.calls.length, 2, "and it waits before trying again");
});

test("rate limited: it stops at once", async () => {
  const site = setup({ respond: () => fails(429, "rate_limit_error", "This request would exceed your organization's rate limit.") });
  const { status, body } = await site.get();
  assert.equal(status, 502);
  assert.equal(body.reason, "rate_limited");
  assert.equal(site.calls.length, 2);
  assert.equal(site.entry().billed, 0);
});

test("a bad key: it stops at once", async () => {
  const site = setup({ respond: () => fails(401, "authentication_error", "invalid x-api-key") });
  const { status, body } = await site.get();
  assert.equal(status, 502);
  assert.equal(body.reason, "rejected");
  assert.equal(body.detail.status, 401);
  assert.equal(site.calls.length, 2);
});

test("no key configured: it says so without calling anything", async () => {
  const site = setup({ respond: alwaysGood, hasKey: false });
  const { status, body } = await site.get();
  assert.equal(status, 502);
  assert.equal(body.reason, "not_configured");
  assert.equal(site.calls.length, 0);
});

test("searches that hang are cut off in time to answer before the function's limit", async () => {
  const site = setup({ respond: () => hangs(), limits: { deadlineMs: 600, reserveMs: 40, minCallMs: 200, callTimeoutMs: 250, minResumeMs: 20 } });
  site.state.realClock = true;
  const started = Date.now();
  const { status, body } = await site.get();
  const took = Date.now() - started;

  assert.equal(status, 502);
  assert.equal(body.reason, "timeout");
  assert.ok(took < 900, `answered after ${took} ms`);
  assert.equal(site.calls.length, 3, "two together, one more while there was time, none after");
  assert.equal(site.entry().billed, 3, "a search that timed out may still have been charged");
});

test("a slow first pair leaves no time for replacements", async () => {
  const slowBad = () => async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return saysText("nothing")();
  };
  const site = setup({ respond: slowBad, limits: { deadlineMs: 400, reserveMs: 20, minCallMs: 250, callTimeoutMs: 300, minResumeMs: 20 } });
  site.state.realClock = true;
  const { status } = await site.get();
  assert.equal(status, 502);
  assert.equal(site.calls.length, 2);
});

// ── The store ────────────────────────────────────────────────────────────────

test("a store that is down does not stop it answering", async () => {
  const calls = [];
  const client = new Anthropic({
    apiKey: "test-key",
    async fetch(_url, init) {
      calls.push(JSON.parse(init.body));
      return says(plan(`P${calls.length}`))();
    },
  });
  const logs = [];
  const handler = createPlansHandler({
    getClient: () => client,
    store: { async get() { throw new Error("store offline"); }, async set() { throw new Error("store offline"); } },
    now: () => NOON_IST,
    log: (line) => logs.push(line),
  });
  const address = "https://www.farzidate.com/api/plans?city=bangalore&vibe=sundress&v=1";
  const response = await handler(new Request(address));
  assert.equal(response.status, 200);
  const first = await response.json();
  assert.equal(first.plans.length, 2);
  assert.ok(logs.some((line) => line.includes("could not read the store")));
  assert.ok(logs.some((line) => line.includes("could not write the store")));

  // The running function remembers what it made, so the next request costs nothing.
  const again = await handler(new Request(address));
  assert.deepEqual(await again.json(), first);
  assert.equal(again.headers.get("x-plans-source"), "memory");
  assert.equal(calls.length, 2);
});

test("a store that loses its entries does not cause the same plans to be made twice", async () => {
  const forgetful = { get: async () => null, set: async () => {} };
  const calls = [];
  const client = new Anthropic({
    apiKey: "test-key",
    async fetch(_url, init) {
      calls.push(JSON.parse(init.body));
      return says(plan(`P${calls.length}`))();
    },
  });
  let clock = NOON_IST;
  const handler = createPlansHandler({ getClient: () => client, store: forgetful, now: () => clock, log: () => {} });
  const get = async (query) => (await handler(new Request(`https://www.farzidate.com/api/plans${query}`))).json();

  const first = await get("?city=bangalore&vibe=sundress&v=1");
  clock += 60 * MINUTE;
  assert.deepEqual(await get("?city=bangalore&vibe=sundress&v=1"), first);
  assert.equal(calls.length, 2);
  await get("?city=mumbai&vibe=event&v=1");
  assert.equal(calls.length, 4, "another city and vibe is still made");

  // The next day it makes new ones, and still knows yesterday's places.
  clock += DAY;
  const tomorrow = await get("?city=bangalore&vibe=sundress&v=1");
  assert.equal(calls.length, 6);
  assert.notDeepEqual(tomorrow.plans, first.plans);
  assert.ok(calls[5].messages[0].content.includes(` AVOID: ${names(...first.plans).join(", ")}.`));
  assert.deepEqual(titlesTaken(calls[5]), [...first.plans.map((p) => p.title), ...bundledTitles], "and yesterday's titles");
});

test("the newer of the store's copy and the function's own is used", async () => {
  // This copy of the function made one plan; meanwhile another copy completed the pair.
  const shared = new Map();
  let healthy = false;
  const one = setup({ respond: (call) => (call.n === 0 || healthy ? says(plan(`A${call.n}`)) : saysText("nothing")), store: shared });
  const partial = await one.get();
  assert.equal(partial.body.plans.length, 1);

  const two = setup({ respond: (call) => says(plan(`B${call.n}`)), store: shared, at: NOON_IST + 11 * MINUTE });
  const complete = await two.get();
  assert.equal(complete.body.plans.length, 2);

  healthy = true;
  one.state.now = NOON_IST + 12 * MINUTE;
  const seen = await one.get();
  assert.deepEqual(seen.body, complete.body);
  assert.equal(seen.headers.get("x-plans-source"), "store");
  assert.equal(one.calls.length, 3, "the first copy does not search again");
});

test("anything unexpected in the store is ignored", async () => {
  const day = istDay(NOON_IST);
  const good = { v: 1, city: "bangalore", vibe: "sundress", day, generated: "2026-12-08", plans: [plan("A"), plan("B")], tries: 2, billed: 2, lastTry: NOON_IST, lastError: null, older: null };
  const wrong = {
    "another city's entry": { ...good, city: "mumbai" },
    "an older format": { ...good, v: 0 },
    "a plan with a missing field": { ...good, plans: [plan("A"), { ...plan("B"), summary: undefined }] },
    "a plan with no stops": { ...good, plans: [plan("A"), plan("B", { stops: [] })] },
    "not an entry at all": "hello",
  };
  for (const [what, value] of Object.entries(wrong)) {
    const store = new Map([["plans:v1:bangalore:sundress", JSON.stringify(value)]]);
    const site = setup({ respond: alwaysGood, store });
    const { status, body } = await site.get();
    assert.equal(status, 200, what);
    assert.equal(site.calls.length, 2, what);
    assert.deepEqual(body.plans.map((p) => p.title).sort(), ["Plan P0", "Plan P1"], what);
  }
  // And a sound entry is used as it is.
  const site = setup({ respond: alwaysGood, store: new Map([["plans:v1:bangalore:sundress", JSON.stringify(good)]]) });
  const { body } = await site.get();
  assert.equal(site.calls.length, 0);
  assert.deepEqual(body.plans, [plan("A"), plan("B")]);
});

// ── Requests it refuses ──────────────────────────────────────────────────────

test("only the one exact address for each city and vibe is answered", async () => {
  const site = setup({ respond: alwaysGood });
  const bad = [
    "",
    "?city=bangalore&vibe=sundress",
    "?city=bangalore&vibe=sundress&v=2",
    "?vibe=sundress&city=bangalore&v=1",
    "?city=paris&vibe=sundress&v=1",
    "?city=bangalore&vibe=brunch&v=1",
    "?city=Bangalore&vibe=sundress&v=1",
    "?city=bangalore&vibe=sundress&v=1&extra=1",
    "?city=bangalore&vibe=sundress&v=1&",
    "?city=bangalore&city=mumbai&vibe=sundress&v=1",
    "?city=bangalore%20&vibe=sundress&v=1",
    "?city=constructor&vibe=sundress&v=1",
    "?city=bangalore&vibe=constructor&v=1",
  ];
  for (const query of bad) {
    const { status, headers, body } = await site.get(query);
    assert.equal(status, 400, query);
    assert.equal(headers.get("cache-control"), "no-store", query);
    assert.match(body.error, /^Use \/api\/plans\?city=/, query);
  }
  assert.equal(site.calls.length, 0);
});

test("only GET is answered", async () => {
  const site = setup({ respond: alwaysGood });
  for (const method of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) {
    const response = await createPlansHandler({ getClient: () => null, store: { get: async () => null, set: async () => {} } })(
      new Request("https://www.farzidate.com/api/plans?city=bangalore&vibe=sundress&v=1", { method }),
    );
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get("allow"), "GET", method);
  }
  assert.equal(site.calls.length, 0);
});

// ── Reading replies ──────────────────────────────────────────────────────────

test("reads a plan however the reply is wrapped", () => {
  const expected = plan("A");
  const compact = JSON.stringify(expected);
  const pretty = JSON.stringify(expected, null, 2);
  const text = (...parts) => ({ content: parts.map((part) => ({ type: "text", text: part })) });
  const cited = compact.indexOf("Coffee at A.");
  const shapes = {
    "bare JSON": text(compact),
    "a preamble first": text("Here is the plan you asked for:", pretty),
    "markdown fences": text("```json\n" + pretty + "\n```"),
    "split across blocks by a citation": {
      content: [
        ...searched,
        { type: "text", text: "I'll look up current spots." },
        { type: "text", text: compact.slice(0, cited) },
        { type: "text", text: "Coffee at A.", citations: [{ type: "web_search_result_location", url: "https://example.com", title: "t", cited_text: "c" }] },
        { type: "text", text: compact.slice(cited + "Coffee at A.".length) },
      ],
    },
    "cite tags inside the text": text(compact.replace("Coffee at A.", '<cite index="1-1">Coffee at A.</cite>')),
    "trailing commas": text(pretty.replace(/"\n(\s*)\}/g, '",\n$1}').replace(/\}\n(\s*)\]/g, "},\n$1]")),
    "a small object before the plan": text('{"status": "searching"}', compact),
  };
  for (const [what, reply] of Object.entries(shapes)) {
    assert.deepEqual(planFromMessage(reply, "Bangalore"), expected, what);
  }
});

test("turns numbers into text and fills in a missing title", () => {
  const reply = { content: [{ type: "text", text: JSON.stringify({ stops: [{ name: "Only Place, Area", description: "Nice.", cost: 1000, time: 11 }] }) }] };
  assert.deepEqual(planFromMessage(reply, "Mumbai"), {
    title: "Your Mumbai Date Plan", summary: "",
    stops: [{ emoji: "", name: "Only Place, Area", time: "11", description: "Nice.", tip: "", cost: "1000" }],
    total_budget: "", what_to_wear: "", playlist_mood: "",
  });
});

test("says why a reply has no plan in it", () => {
  const why = (reply) => {
    try {
      planFromMessage(reply, "Bangalore");
      return "no error";
    } catch (error) {
      assert.ok(error instanceof PlanError);
      return error.message;
    }
  };
  assert.equal(why({ content: [{ type: "text", text: "Sorry, nothing tonight." }] }), "Parse failed");
  assert.equal(why({ content: [{ type: "text", text: '{"title": "Nothing", "stops": []}' }] }), "No stops");
  assert.equal(why({ content: searched }), "Empty");
  assert.equal(why({ stop_reason: "refusal", content: [] }), "Empty");
  assert.equal(why({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), "Overloaded");
});

test("judges whether a plan is fit to show", () => {
  assert.equal(planFlaw(plan("A")), null);
  const late = plan("A");
  late.stops.forEach((stop, i) => { stop.time = ["8:00 PM", "9:30 PM", "11:45 PM", "1:00 AM"][i]; });
  assert.equal(planFlaw(late), null, "after midnight still counts as later the same night");
  const untimed = plan("A");
  untimed.stops[1].time = "Afternoon";
  assert.equal(planFlaw(untimed), null);
  assert.equal(planFlaw(plan("A", { stops: plan("A").stops.slice(1) })), "3 stops instead of 4");
  const backwards = plan("A");
  backwards.stops[3].time = "9:00 AM";
  assert.equal(planFlaw(backwards), "stops out of time order");
});

test("recognises the same place written differently", () => {
  assert.equal(placeKey("Third Wave Coffee, Indiranagar"), "thirdwavecoffee");
  assert.equal(placeKey("third wave  COFFEE , Koramangala"), "thirdwavecoffee");
  assert.equal(placeKey("Toit (Brewpub)"), "toitbrewpub");
  assert.equal(placeKey("Café Noir, UB City"), placeKey("CAFE NOIR, Lavelle Road"));
  assert.equal(placeKey("Smoke House Deli – Indiranagar"), "smokehousedeliindiranagar");
  assert.equal(placeKey("バー Trèsind, BKC"), "ハーtresind", "other scripts keep their letters, without marks");
  assert.equal(placeKey(", Indiranagar"), "");

  const same = (a, b) => samePlace(placeKey(a), placeKey(b));
  assert.ok(same("Third Wave Coffee, Indiranagar", "THIRD WAVE COFFEE, HSR"));
  assert.ok(same("India Gate, Central Delhi", "India Gate Lawns, Rajpath"), "a longer name for the same landmark");
  assert.ok(same("India Gate Lawns, Rajpath", "India Gate, Central Delhi"));
  assert.ok(!same("Toit, Indiranagar", "Toit Brewpub, Indiranagar"), "short names have to match exactly");
  assert.ok(!same("Lodhi Garden, Lodhi Road", "Lodi The Garden Restaurant, Lodhi Colony"));
  assert.ok(!same("Cubbon Park, MG Road", "Lalbagh, Jayanagar"));
  assert.ok(!same(", Indiranagar", ", Koramangala"), "a name with no place in it matches nothing");
  assert.notEqual(placeKey("Cubbon Park, MG Road"), placeKey("Lalbagh, Jayanagar"));
});

test("recognises the same title written differently", () => {
  assert.equal(titleKey("Brunch, Blooms & Golden Hour"), "brunchbloomsandgoldenhour");
  assert.equal(titleKey("brunch blooms AND golden hour!"), titleKey("Brunch, Blooms & Golden Hour"));
  assert.equal(titleKey("Café Crawl"), titleKey("CAFE CRAWL"));
  assert.equal(titleKey("Rock&Roll Night"), titleKey("Rock and Roll Night"));
  assert.notEqual(titleKey("Old Bangalore Love Stroll"), titleKey("Old Bangalore Stroll"));
  assert.equal(titleKey("❤️ ✨"), "");
});

test("counts a plan's age in days the way the app does", () => {
  const at = (day, hour) => Date.UTC(2026, 11, day, hour);
  assert.equal(ageInDays("2026-12-08", at(8, 0)), 0);
  assert.equal(ageInDays("2026-12-08", at(8, 23)), 0);
  assert.equal(ageInDays("2026-12-08", at(9, 0)), 1);
  assert.equal(ageInDays("2026-12-08", at(11, 12)), 3);
  assert.equal(ageInDays("2026-12-09", at(8, 12)), 0, "a date in the future counts as today");
  assert.equal(ageInDays("yesterday", at(8, 12)), Infinity);
  assert.equal(ageInDays(null, at(8, 12)), Infinity);
});
