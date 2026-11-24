import { describe, it, expect, vi, afterEach } from "vitest";
import {
  requestFlavor, fallbackLine, FlavorOutputSchema, testConnection, classifyBedrockError, bedrockConverseUrl, TEST_DEADLINE_MS,
} from "../server/bedrock/adapter.js";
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

describe("Bedrock region validation - no request can leave for another host", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.AWS_REGION;
  });

  const spyFetch = () => vi.fn(async () => new Response("{}")) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

  it.each([["evil.example#"], ["x@evil.example:443/"], ["us-east-1.evil.example"], ["US-EAST-1"], [""]])(
    "region %j is rejected before any fetch",
    async (region) => {
      const c = liveConfig();
      c.region = region;
      const f = spyFetch();
      await expect(requestFlavor(c, persona, ctx, f)).rejects.toThrow();
      expect(c.modelRequestsUsed).toBe(0); // budget not spent either
      const t = await testConnection(c, f);
      expect(t.ok).toBe(false);
      expect(t.category).toBe("config");
      expect(f).not.toHaveBeenCalled();
    },
  );

  it("builds the URL with new URL() on the exact regional host and encodes the model id", () => {
    const url = bedrockConverseUrl("us-gov-west-1", "anthropic.model/v1:0?x#y");
    expect(url.hostname).toBe("bedrock-runtime.us-gov-west-1.amazonaws.com");
    expect(url.protocol).toBe("https:");
    expect(url.pathname).toBe("/model/anthropic.model%2Fv1%3A0%3Fx%23y/converse");
    expect(url.search).toBe("");
    expect(url.hash).toBe("");
  });

  it("valid requests go only to the Bedrock runtime host", async () => {
    const seen: string[] = [];
    const f = (async (input: URL | string) => {
      seen.push(new URL(String(input)).hostname);
      return new Response(JSON.stringify({ output: { message: { content: [{ text: JSON.stringify({ eventId: "evt-99", line: "ok", tone: "whisper" }) }] } } }));
    }) as unknown as typeof fetch;
    await requestFlavor(liveConfig(), persona, ctx, f);
    expect(seen).toEqual(["bedrock-runtime.us-east-1.amazonaws.com"]);
  });

  it("an invalid AWS_REGION in the environment is ignored with a warning that omits the value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.AWS_REGION = "evil.example#";
    const c = new AppConfig("/tmp/haunted-test");
    expect(c.region).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain("evil");
  });

  it("a valid AWS_REGION in the environment is used", () => {
    process.env.AWS_REGION = "eu-west-2";
    expect(new AppConfig("/tmp/haunted-test").region).toBe("eu-west-2");
  });
});

describe("authored fallback is total", () => {
  it.each([["constructor"], ["__proto__"], ["toString"], ["hasOwnProperty"], ["valueOf"], ["no_such_kind"]])(
    "event kind %j yields the failure_taunt fallback",
    (kind) => {
      const fb = fallbackLine(persona, kind, "evt-x");
      expect(fb).toEqual(fallbackLine(persona, "failure_taunt", "evt-x"));
    },
  );

  it("skips empty pools and still returns a line when every pool is empty", () => {
    const sparse = { ...persona, fallbacks: { failure_taunt: [], other: [{ line: "Still here.", tone: "solemn" as const }] } };
    expect(fallbackLine(sparse, "failure_taunt", "e").line).toBe("Still here.");
    const empty = { ...persona, fallbacks: { failure_taunt: [] } };
    const last = fallbackLine(empty, "constructor", "e");
    expect(last.line.length).toBeGreaterThan(0);
    expect(last.line.length).toBeLessThanOrEqual(90);
    expect(FlavorOutputSchema.parse(last)).toEqual(last);
  });
});

describe("connection test deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up at 4 s even if fetch never settles, and does not retry", async () => {
    vi.useFakeTimers();
    expect(TEST_DEADLINE_MS).toBe(4000);
    const never = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    let settled: unknown = null;
    const p = testConnection(liveConfig(), never).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(3999);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled).toMatchObject({ ok: false, category: "network" });
    expect(never).toHaveBeenCalledTimes(1);
  });

  it("aborts the fetch signal at the deadline", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const f = ((_u: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const p = testConnection(liveConfig(), f);
    await vi.advanceTimersByTimeAsync(TEST_DEADLINE_MS);
    await p;
    expect(signal?.aborted).toBe(true);
  });
});
