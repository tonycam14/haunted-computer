/**
 * Bedrock flavor adapter. Optional, asynchronous, bounded.
 *
 * Spec section 7 / acceptance A08:
 *  - Output schema: { eventId, line (<=90 chars), tone in whisper|teasing|solemn }.
 *  - Validate with Zod and reject unknown fields.
 *  - 4-second deadline, no automatic retry, one outstanding call.
 *  - Never sends real filesystem content, OS username, secrets, etc.
 *  - On any failure (timeout, bad output, expired key, offline), the caller uses
 *    the authored fallback. This module throws; the caller catches.
 */
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { PersonaContent } from "../content/schemas.js";

export const FlavorOutputSchema = z
  .object({
    eventId: z.string(),
    line: z.string().max(90),
    tone: z.enum(["whisper", "teasing", "solemn"]),
  })
  .strict(); // reject unknown fields

export type FlavorOutput = z.infer<typeof FlavorOutputSchema>;

export interface FlavorContext {
  eventId: string;
  eventKind: string;
  costumeId: string | null;
  difficulty: string;
  hauntLevel: number;
  recentLines: Array<{ line: string; tone: string }>; // at most 6
  /** Short bounded summary of what the player actually did, e.g. "failed multiples stage twice". */
  eventSummary: string;
}

const DEADLINE_MS = 4000;
const MAX_OUTPUT_TOKENS = 120;

/** Builds the bounded prompt. Deliberately excludes any sensitive host data. */
function buildPrompt(persona: PersonaContent, ctx: FlavorContext): string {
  const recent = ctx.recentLines
    .slice(0, 6)
    .map((l) => `- (${l.tone}) ${l.line}`)
    .join("\n");
  return [
    `You are ${persona.name}. ${persona.personality}`,
    `Costume: ${ctx.costumeId ?? "none"}. Difficulty: ${ctx.difficulty}. Haunt level: ${ctx.hauntLevel}/5.`,
    `Event: ${ctx.eventKind}. The player: ${ctx.eventSummary}.`,
    recent ? `Recent lines:\n${recent}` : "",
    `Reply with ONE line of at most 90 characters, in character. Choose a tone from whisper, teasing, solemn.`,
    `Return strict JSON: {"eventId":"${ctx.eventId}","line":"...","tone":"..."}. No other text.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Maps persona+context into a Bedrock Converse request body. */
function buildConverseBody(prompt: string): unknown {
  return {
    messages: [{ role: "user", content: [{ text: prompt }] }],
    inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0.8 },
  };
}

/**
 * Performs one flavor request with a hard deadline. Throws on timeout, network
 * failure, non-2xx, or schema-invalid output. Never retries.
 */
export async function requestFlavor(
  config: AppConfig,
  persona: PersonaContent,
  ctx: FlavorContext,
  fetchImpl: typeof fetch = fetch,
): Promise<FlavorOutput> {
  if (!config.canSpendRequest()) {
    throw new Error("flavor: not eligible (offline, no credential, or budget exhausted)");
  }
  const region = config.region;
  const modelId = config.modelId;
  const key = config.getCredential();
  if (!region || !modelId || !key) {
    throw new Error("flavor: missing region, model, or credential");
  }

  config.spendRequest();

  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(
    modelId,
  )}/converse`;
  const body = buildConverseBody(buildPrompt(persona, ctx));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`flavor: bedrock returned ${res.status}`);
    }
    const json = (await res.json()) as {
      output?: { message?: { content?: Array<{ text?: string }> } };
    };
    const text = json.output?.message?.content?.find((c) => typeof c.text === "string")?.text ?? "";
    const parsed = extractJson(text);
    const validated = FlavorOutputSchema.parse(parsed);
    // Ensure the line is actually tied to the requested event.
    if (validated.eventId !== ctx.eventId) {
      throw new Error("flavor: eventId mismatch");
    }
    return validated;
  } finally {
    clearTimeout(timer);
  }
}

/** Extracts the first JSON object from a model response. */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("flavor: no JSON object in response");
  return JSON.parse(text.slice(start, end + 1));
}

/** Picks an authored fallback line for an event kind. Always available offline. */
export function fallbackLine(persona: PersonaContent, eventKind: string, eventId: string): FlavorOutput {
  const pool =
    persona.fallbacks[eventKind] ??
    persona.fallbacks["failure_taunt"] ??
    Object.values(persona.fallbacks)[0];
  const choice = pool[0];
  return { eventId, line: choice.line, tone: choice.tone };
}

// ---------------------------------------------------------------------------
// Connection test (spec section 9). One small, explicitly player-initiated
// request. It does NOT count against the per-session flavor budget. Failures are
// classified separately so the player knows what to fix; offline play is never
// affected by the outcome.
// ---------------------------------------------------------------------------

export type TestCategory =
  | "ok"
  | "auth"            // key invalid or expired
  | "model_access"    // key works but lacks permission for this model
  | "region_model"    // model / inference profile not found or not valid in this region
  | "throttled"
  | "model_error"     // model-side failure or timeout
  | "service"         // Bedrock unavailable / internal error
  | "network"         // no internet, DNS, TLS, or our deadline hit
  | "config";         // nothing to test with

export interface TestResult {
  ok: boolean;
  category: TestCategory;
  message: string;
  status?: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

const AUTH_HINTS = /unrecognizedclient|invalidsignature|expiredtoken|expired|security token|bearer|not authorized to perform.*bedrock|invalid.*(key|token)|authenticat/i;

/** Maps a Bedrock HTTP failure to a category. Exported for tests. */
export function classifyBedrockError(status: number, errorType: string, message: string): TestCategory {
  const blob = `${errorType} ${message}`;
  if (status === 401) return "auth";
  if (status === 403) return AUTH_HINTS.test(blob) && !/model/i.test(errorType) ? "auth" : "model_access";
  if (status === 404) return "region_model";
  if (status === 400) return "region_model"; // ValidationException: usually a bad model id / region pairing
  if (status === 429) return "throttled";
  if (status === 408 || status === 424) return "model_error";
  return "service";
}

const TEST_MESSAGES: Record<TestCategory, string> = {
  ok: "Connected. Live flavor lines are ready.",
  auth: "The API key was rejected. It may be wrong or expired. Create a new key in the Bedrock console.",
  model_access: "The key works, but it is not allowed to use this model. Check model access and IAM permissions.",
  region_model: "That model or inference profile was not found or is not valid in this region. Check both values.",
  throttled: "Bedrock is throttling requests (account quota). Try again in a minute.",
  model_error: "The model had an error or timed out. Try again, or pick another model.",
  service: "Bedrock is unavailable right now. Try again later.",
  network: "Could not reach Bedrock (no internet, DNS or TLS problem, or it took too long).",
  config: "Region, model and key are all required before testing.",
};

export async function testConnection(config: AppConfig, fetchImpl: typeof fetch = fetch): Promise<TestResult> {
  const region = config.region, modelId = config.modelId, key = config.getCredential();
  if (!region || !modelId || !key) return { ok: false, category: "config", message: TEST_MESSAGES.config };

  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(modelId)}/converse`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: [{ text: "Reply with the single word: ready" }] }],
        inferenceConfig: { maxTokens: 5 },
      }),
      signal: controller.signal,
    });
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as { usage?: { inputTokens?: number; outputTokens?: number } };
      return { ok: true, category: "ok", message: TEST_MESSAGES.ok, status: res.status, usage: json.usage };
    }
    const errorType = res.headers.get("x-amzn-errortype") ?? "";
    const body = (await res.json().catch(() => ({}))) as { message?: string; Message?: string };
    const category = classifyBedrockError(res.status, errorType, body.message ?? body.Message ?? "");
    return { ok: false, category, message: TEST_MESSAGES[category], status: res.status };
  } catch {
    return { ok: false, category: "network", message: TEST_MESSAGES.network };
  } finally {
    clearTimeout(timer);
  }
}
