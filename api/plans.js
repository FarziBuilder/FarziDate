// GET /api/plans?city=<id>&vibe=<id>&v=1
// Two ready-made plans for a city and vibe, made at most a few times a day and cached.
// The iPhone app shows these first, so its first searches do not wait for a live one.
// The work is in server/plans.js; this file hands it the real Anthropic client and store.

import Anthropic from "@anthropic-ai/sdk";
import { getCache } from "@vercel/functions";
import { createPlansHandler } from "../server/plans.js";

let client = null;

const handlePlans = createPlansHandler({
  getClient() {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return null;
    client ??= new Anthropic({ apiKey });
    return client;
  },
  // Vercel's Runtime Cache: kept across deployments, shared by every copy of this function.
  store: getCache({ namespace: "farzidate" }),
});

export default {
  fetch(request) {
    return handlePlans(request);
  },
};
