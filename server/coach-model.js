import { createHash, timingSafeEqual } from "node:crypto";
import { getVercelOidcTokenSync } from "@vercel/oidc";

/**
 * @typedef {{ method?: string, body?: unknown, headers?: Record<string, string | string[] | undefined> }} CoachRequest
 * @typedef {{ setHeader(name: string, value: string): void, status(code: number): CoachResponse, json(value: unknown): void }} CoachResponse
 */

/** @type {Map<string, { count: number; until: number }>} */
const publicRequests = new Map();

/** @param {string} key @param {number} limit */
function withinPreviewLimit(key, limit) {
  const now = Date.now();
  const previous = publicRequests.get(key);
  if (previous && previous.until > now) {
    if (previous.count >= limit) return false;
    previous.count++;
    return true;
  }
  if (publicRequests.size >= 512) {
    for (const [name, entry] of publicRequests) {
      if (entry.until <= now) publicRequests.delete(name);
    }
    if (publicRequests.size >= 512) return false;
  }
  publicRequests.set(key, { count: 1, until: now + 60_000 });
  return true;
}

/**
 * @param {CoachRequest} req
 * @param {CoachResponse} res
 * @param {boolean} enabled
 * @param {"text" | "audio"} category
 */
export function checkPilot(req, res, enabled, category = "text") {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "POST only." });
    return false;
  }
  if (!enabled) {
    res.status(503).json({ error: "AI is unavailable in this deployment." });
    return false;
  }

  if (process.env.AI_PUBLIC_DEMO_ENABLED === "true") {
    const ip = req.headers?.["x-vercel-forwarded-for"];
    const address = typeof ip === "string" ? ip.slice(0, 100) : "local";
    const limit = category === "audio" ? 45 : 18;
    if (withinPreviewLimit(category + ":" + address, limit) &&
        withinPreviewLimit(category, limit * 8)) return true;
    res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "AI is busy. Try again in a minute." });
    return false;
  }

  const expected = process.env.AI_DEMO_ACCESS_CODE ?? "";
  if (expected.length < 24) {
    res.status(503).json({ error: "AI is unavailable in this deployment." });
    return false;
  }
  const actual = req.headers?.["x-ai-demo-code"];
  /** @param {string} value */
  const hash = (value) => createHash("sha256").update(value).digest();
  if (typeof actual !== "string" || actual.length > 256 || !timingSafeEqual(hash(actual), hash(expected))) {
    res.status(403).json({ error: "Check the private preview access code." });
    return false;
  }
  return true;
}

/** @param {unknown} body @returns {Record<string, unknown> | null} */
export function readBody(body) {
  try {
    const value = typeof body === "string" ? JSON.parse(body) : body;
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function gatewayToken() {
  if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
  try {
    return getVercelOidcTokenSync();
  } catch {
    return undefined;
  }
}

export function coachModelReady() {
  return Boolean(process.env.DASHSCOPE_API_KEY || process.env.DEEPSEEK_API_KEY || gatewayToken());
}

export class CoachModelError extends Error {
  /** @param {number} providerStatus */
  constructor(providerStatus) {
    super("AI provider unavailable.");
    this.providerStatus = providerStatus;
  }
}

/** @param {{system: string, input: unknown, schema: Record<string, unknown>, maxTokens: number, timeout?: number}} options */
export async function coachJson({ system, input, schema, maxTokens, timeout = 12_000 }) {
  const dashscope = process.env.DASHSCOPE_API_KEY;
  const deepseek = process.env.DEEPSEEK_API_KEY;
  const token = dashscope || deepseek || gatewayToken();
  if (!token) throw new CoachModelError(503);

  const endpoint = dashscope
    ? "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions"
    : deepseek ? "https://api.deepseek.com/chat/completions" : "https://ai-gateway.vercel.sh/v1/chat/completions";
  const modelOptions = dashscope ? { model: "qwen3.7-flash", enable_thinking: false }
    : deepseek ? { model: "deepseek-flash", thinking: { type: "disabled" } }
    : { model: process.env.AI_GATEWAY_MODEL || "alibaba/qwen3.7-flash", reasoning: { effort: "none" } };

  const response = await fetch(
    endpoint,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({
        ...modelOptions,
        max_tokens: maxTokens,
        temperature: 0.2,
        response_format: dashscope || deepseek
          ? { type: "json_object" }
          : { type: "json_schema", json_schema: { name: "coach_response", schema } },
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(input) },
        ],
      }),
    },
  );

  if (!response.ok) {
    // Retain only non-sensitive diagnostic metadata in the platform logs.
    let code;
    try {
      const failure = await response.json();
      code = failure.error?.code ?? failure.error?.type;
    } catch {
      // Some upstream failures have no JSON body.
    }
    console.warn("Coach model request failed", response.status,
      typeof code === "string" && /^[a-z0-9_-]{1,64}$/i.test(code) ? code : "");
    throw new CoachModelError(response.status);
  }
  const result = await response.json();
  const content = readBody(result.choices?.[0]?.message?.content);
  if (!content) throw new CoachModelError(502);
  return content;
}

/** @param {CoachResponse} res @param {unknown} error */
export function coachError(res, error) {
  const providerStatus = error instanceof CoachModelError ? error.providerStatus : 502;
  if (providerStatus === 401 || providerStatus === 402 || providerStatus === 403) {
    return res.status(503).json({ error: "AI model needs activation or credits." });
  }
  if (providerStatus === 429) {
    return res.status(429).json({ error: "The model is busy. Try again in a moment." });
  }
  return res.status(502).json({ error: "AI feedback is temporarily unavailable. Try again." });
}
