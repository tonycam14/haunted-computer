import { describe, it, expect } from "vitest";
import { requestFlavor, fallbackLine, FlavorOutputSchema, testConnection, classifyBedrockError } from "../server/bedrock/adapter.js";
import { AppConfig } from "../server/config.js";
import { loadAllContent } from "../server/content/loader.js";

const persona = loadAllContent().persona;

function liveConfig(): AppConfig {
  const c = new AppConfig("/tmp/haunted-test");
  c.mode = "live";
  c.region = "us-east-1";
  c.modelId = "test-model";
  c.setCredential("fake-key");
  return c;
}

function bedrockResponse(payloadText: string): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({ output: { message: { content: [{ text: payloadText }] } } }),
      { status: 200 },
    )) as unknown as typeof fetch;
}

const ctx = {
  eventId: "evt-99",
  eventKind: "failure_taunt",
  costumeId: "vampire",
  difficulty: "standard",
  hauntLevel: 2,
  recentLines: [],
  eventSummary: "failed the multiples stage twice",
};

describe("Bedrock flavor adapter - acceptance A08", () => {
  it("accepts well-formed output", async () => {
    const fetchImpl = bedrockResponse(
      JSON.stringify({ eventId: "evt-99", line: "The numbers were kind.", tone: "teasing" }),
    );
    const out = await requestFlavor(liveConfig(), persona, ctx, fetchImpl);
    expect(out.line).toBe("The numbers were kind.");
    expect(out.tone).toBe("teasing");
  });

  it("rejects unknown fields (strict schema)", async () => {
    const fetchImpl = bedrockResponse(
      JSON.stringify({ eventId: "evt-99", line: "hi", tone: "whisper", command: "rm -rf /" }),
    );
    await expect(requestFlavor(liveConfig(), persona, ctx, fetchImpl)).rejects.toThrow();
  });

  it("rejects over-length lines", () => {
    const long = "x".repeat(91);
    expect(() => FlavorOutputSchema.parse({ eventId: "e", line: long, tone: "whisper" })).toThrow();
  });

  it("rejects a response tied to a different event", async () => {
    const fetchImpl = bedrockResponse(
      JSON.stringify({ eventId: "OTHER", line: "stale", tone: "solemn" }),
    );
    await expect(requestFlavor(liveConfig(), persona, ctx, fetchImpl)).rejects.toThrow();
  });

  it("throws on a non-2xx bedrock response", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 403 })) as unknown as typeof fetch;
    await expect(requestFlavor(liveConfig(), persona, ctx, fetchImpl)).rejects.toThrow();
  });

  it("does not spend requests in offline mode", async () => {
    const offline = new AppConfig("/tmp/haunted-test");
    await expect(requestFlavor(offline, persona, ctx)).rejects.toThrow();
    expect(offline.modelRequestsUsed).toBe(0);
  });

  it("enforces the per-session request budget", async () => {
    const c = liveConfig();
    c.modelRequestBudget = 1;
    const fetchImpl = bedrockResponse(
      JSON.stringify({ eventId: "evt-99", line: "one", tone: "whisper" }),
    );
    await requestFlavor(c, persona, ctx, fetchImpl);
    await expect(requestFlavor(c, persona, ctx, fetchImpl)).rejects.toThrow();
    expect(c.modelRequestsUsed).toBe(1);
  });

  it("always has an authored fallback", () => {
    const fb = fallbackLine(persona, "failure_taunt", "evt-1");
    expect(fb.line.length).toBeLessThanOrEqual(90);
    expect(["whisper", "teasing", "solemn"]).toContain(fb.tone);
  });
});

describe("Bedrock connection test - separate failure categories (section 9)", () => {
  const reply = (status: number, errorType = "", message = "") =>
    (async () => new Response(JSON.stringify({ message }), { status, headers: { "x-amzn-errortype": errorType } })) as unknown as typeof fetch;

  it("reports success and reads usage from the response, with no cost estimate", async () => {
    const ok = (async () => new Response(JSON.stringify({ output: {}, usage: { inputTokens: 9, outputTokens: 2 } }), { status: 200 })) as unknown as typeof fetch;
    const r = await testConnection(liveConfig(), ok);
    expect(r).toMatchObject({ ok: true, category: "ok", usage: { inputTokens: 9, outputTokens: 2 } });
    expect(JSON.stringify(r)).not.toMatch(/\$|usd|cost/i);
  });

  it.each([
    [403, "UnrecognizedClientException", "The security token included in the request is invalid.", "auth"],
    [403, "AccessDeniedException", "The security token included in the request is expired", "auth"],
    [403, "AccessDeniedException", "You don't have access to the model with the specified model ID.", "model_access"],
    [404, "ResourceNotFoundException", "Model not found", "region_model"],
    [400, "ValidationException", "The provided model identifier is invalid.", "region_model"],
    [429, "ThrottlingException", "Too many requests", "throttled"],
    [424, "ModelErrorException", "", "model_error"],
    [503, "ServiceUnavailableException", "", "service"],
  ])("HTTP %i %s -> %s", async (status, type, message, category) => {
    const r = await testConnection(liveConfig(), reply(status, type, message));
    expect(r.ok).toBe(false);
    expect(r.category).toBe(category);
  });

  it("a network failure is its own category", async () => {
    const boom = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const r = await testConnection(liveConfig(), boom);
    expect(r.category).toBe("network");
  });

  it("does not spend the flavor budget and never echoes the key", async () => {
    const c = liveConfig();
    const r = await testConnection(c, reply(403, "UnrecognizedClientException", "bad"));
    expect(c.modelRequestsUsed).toBe(0);
    expect(JSON.stringify(r)).not.toContain("fake-key");
  });

  it("missing config is reported without any request", async () => {
    const c = new AppConfig("/tmp/haunted-test");
    let called = false;
    const spy = (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch;
    const r = await testConnection(c, spy);
    expect(r.category).toBe("config");
    expect(called).toBe(false);
  });

  it("classifier is exported for reuse", () => {
    expect(classifyBedrockError(401, "", "")).toBe("auth");
  });
});
