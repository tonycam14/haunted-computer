/**
 * Trust-boundary tests: auth guard bypasses, Host/Origin, the test-only token
 * route, credentials never reaching disk, region validation, offline makes no
 * requests, connection-test gating, flavor input limits, and DB shutdown.
 */
import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, isPackagedBuild, type BuildServerOptions, type BuiltServer } from "../server/api/server.js";
import { fallbackLine } from "../server/bedrock/adapter.js";
import { loadAllContent } from "../server/content/loader.js";

const dirs: string[] = [];
const servers: BuiltServer[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.HAUNTED_LAB_E2E;
});

afterAll(async () => {
  for (const s of servers) await s.app.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(prefix = "haunted-sec-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

async function boot(opts: BuildServerOptions = {}): Promise<BuiltServer & { dataDir: string }> {
  const dataDir = opts.dataDir ?? freshDir();
  const b = await buildServer({ ...opts, dataDir });
  await b.app.ready();
  servers.push(b);
  return { ...b, dataDir };
}

async function listen(b: BuiltServer): Promise<number> {
  await b.app.listen({ host: "127.0.0.1", port: 0 });
  const addr = b.app.server.address();
  if (!addr || typeof addr !== "object") throw new Error("not listening");
  return addr.port;
}

/** Sends raw HTTP/1.1 bytes so the request target and headers are exactly what we say. */
function raw(port: number, method: string, target: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  const head =
    `${method} ${target} HTTP/1.1\r\n` +
    Object.entries({ ...headers, "Content-Length": "0", Connection: "close" })
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join("") +
    "\r\n";
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(head));
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (d) => (text += d));
    socket.on("end", () => resolve({ status: Number(text.split(" ")[1]), text }));
    socket.on("error", reject);
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("auth guard cannot be bypassed with encoded or absolute-form targets", () => {
  it.each([["/%61pi/config"], ["/a%70i/config"], ["/%61%70%69/config"], ["/API/config"], ["/api/config/"], ["/api/nope"]])(
    "GET %s without a token is refused",
    async (url) => {
      const b = await boot();
      const res = await b.app.inject({ method: "GET", url, headers: { host: "127.0.0.1" } });
      expect(res.statusCode).toBe(401);
      expect(res.body).not.toContain("credentialAvailable");
    },
  );

  it("an encoded path with a spoofed Host is refused", async () => {
    const b = await boot();
    const res = await b.app.inject({ method: "GET", url: "/%61pi/config", headers: { host: "evil.example" } });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("credentialAvailable");
  });

  it("an encoded path still works with a valid token (it is the same route)", async () => {
    const b = await boot();
    const res = await b.app.inject({
      method: "GET", url: "/%61pi/config", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
    });
    expect(res.statusCode).toBe(200);
  });

  it("POST /%61pi/app/exit without a token never reaches the exit route", async () => {
    const requestExit = vi.fn();
    const b = await boot({ requestExit });
    const res = await b.app.inject({ method: "POST", url: "/%61pi/app/exit", headers: { host: "127.0.0.1" } });
    expect(res.statusCode).toBe(401);
    await wait(200); // the route would call requestExit after 100 ms
    expect(requestExit).not.toHaveBeenCalled();

    // Control: the real, authorised call does reach it.
    const ok = await b.app.inject({
      method: "POST", url: "/api/app/exit", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
    });
    expect(ok.statusCode).toBe(200);
    await wait(200);
    expect(requestExit).toHaveBeenCalledTimes(1);
  });

  it("absolute-form targets are rejected with 400 over a real socket", async () => {
    const requestExit = vi.fn();
    const b = await boot({ requestExit });
    const port = await listen(b);
    const spoofed = await raw(port, "GET", "http://127.0.0.1/api/config", { Host: "evil.example" });
    expect(spoofed.status).toBe(400);
    expect(spoofed.text).not.toContain("credentialAvailable");
    const sameHost = await raw(port, "GET", `http://127.0.0.1:${port}/api/config`, { Host: `127.0.0.1:${port}` });
    expect(sameHost.status).toBe(400);
    const exit = await raw(port, "POST", `http://127.0.0.1:${port}/api/app/exit`, { Host: `127.0.0.1:${port}` });
    expect(exit.status).toBe(400);
    await wait(200);
    expect(requestExit).not.toHaveBeenCalled();
    // Health stays reachable without a token.
    expect((await raw(port, "GET", "/api/health", { Host: `127.0.0.1:${port}` })).status).toBe(200);
  });
});

describe("Host, Origin and session token", () => {
  it("rejects a foreign Origin even with a valid token", async () => {
    const b = await boot();
    for (const origin of ["http://evil.example", "null", "https://127.0.0.1", "http://127.0.0.1.evil.example"]) {
      const res = await b.app.inject({
        method: "GET", url: "/api/config", headers: { host: "127.0.0.1", origin, "x-session-token": b.sessionToken },
      });
      expect(res.statusCode).toBe(403);
    }
  });

  it("rejects tokens that are wrong, empty, or of a different length", async () => {
    const b = await boot();
    const wrongSameLength = b.sessionToken.replace(/[0-9a-f]$/, (c) => (c === "0" ? "1" : "0"));
    for (const token of [wrongSameLength, `${b.sessionToken}x`, b.sessionToken.slice(1), ""]) {
      const res = await b.app.inject({ method: "GET", url: "/api/config", headers: { host: "127.0.0.1", "x-session-token": token } });
      expect(res.statusCode).toBe(401);
    }
  });

  it("when listening, Host and Origin must name the listening port", async () => {
    const b = await boot();
    const port = await listen(b);
    const tok = { "x-session-token": b.sessionToken };
    const other = port === 65535 ? port - 1 : port + 1;

    expect((await raw(port, "GET", "/api/config", { Host: `127.0.0.1:${port}`, ...tok })).status).toBe(200);
    expect((await raw(port, "GET", "/api/config", { Host: `localhost:${port}`, ...tok })).status).toBe(200);
    expect((await raw(port, "GET", "/api/config", { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, ...tok })).status).toBe(200);

    expect((await raw(port, "GET", "/api/config", { Host: `127.0.0.1:${other}`, ...tok })).status).toBe(403);
    expect((await raw(port, "GET", "/api/config", { Host: "127.0.0.1", ...tok })).status).toBe(403);
    expect((await raw(port, "GET", "/api/config", { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${other}`, ...tok })).status).toBe(403);
    expect((await raw(port, "GET", "/api/config", { Host: `127.0.0.1:${port}`, Origin: "http://127.0.0.1", ...tok })).status).toBe(403);
  });
});

describe("test-only token route", () => {
  it("is absent without HAUNTED_LAB_E2E and never returns a token", async () => {
    const b = await boot();
    const anon = await b.app.inject({ method: "GET", url: "/api/test/token", headers: { host: "127.0.0.1" } });
    expect([401, 404]).toContain(anon.statusCode);
    expect(anon.body).not.toContain(b.sessionToken);
    const authed = await b.app.inject({
      method: "GET", url: "/api/test/token", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
    });
    expect(authed.statusCode).toBe(404);
    expect(authed.body).not.toContain(b.sessionToken);
  });

  it("with the flag in a dev checkout it skips only the token check, not Host/Origin", async () => {
    process.env.HAUNTED_LAB_E2E = "1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = await boot();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("WARNING"));
    expect(String(warn.mock.calls[0][0])).not.toContain(b.sessionToken);
    const ok = await b.app.inject({ method: "GET", url: "/api/test/token", headers: { host: "127.0.0.1" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().token).toBe(b.sessionToken);
    const badHost = await b.app.inject({ method: "GET", url: "/api/test/token", headers: { host: "evil.example" } });
    expect(badHost.statusCode).toBe(403);
    expect(badHost.body).not.toContain(b.sessionToken);
    const badOrigin = await b.app.inject({
      method: "GET", url: "/api/test/token", headers: { host: "127.0.0.1", origin: "http://evil.example" },
    });
    expect(badOrigin.statusCode).toBe(403);
  });

  it("detects the packaged layout (runtime/ next to dist/) and the repo is not packaged", () => {
    expect(isPackagedBuild()).toBe(false);
    const root = freshDir("haunted-pkg-");
    const serverDir = join(root, "dist", "server", "api");
    mkdirSync(serverDir, { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    expect(isPackagedBuild(serverDir)).toBe(false);
    mkdirSync(join(root, "runtime"));
    expect(isPackagedBuild(serverDir)).toBe(true);
  });
});

describe("credentials stay in process memory", () => {
  function filesUnder(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? filesUnder(p) : [p];
    });
  }

  it("a posted key is never echoed and never written to any file in the data dir", async () => {
    const key = `FAKE-BEDROCK-KEY-${Math.random().toString(36).slice(2)}-do-not-persist`;
    const b = await boot();
    const h = { host: "127.0.0.1", "x-session-token": b.sessionToken };
    const post = await b.app.inject({ method: "POST", url: "/api/credentials", headers: h, payload: { key } });
    expect(post.statusCode).toBe(200);
    expect(post.body).not.toContain(key);
    const cfg = await b.app.inject({ method: "GET", url: "/api/config", headers: h });
    expect(cfg.json().credentialAvailable).toBe(true);
    expect(cfg.body).not.toContain(key);
    // Exercise writes so the database and WAL have real content.
    await b.app.inject({ method: "POST", url: "/api/config", headers: h, payload: { mode: "live", region: "us-east-1", modelId: "m" } });
    const run = (await b.app.inject({ method: "POST", url: "/api/runs", headers: h, payload: { gameId: "crypt-runner", seed: 1, contentVersion: 1 } })).json().runId;
    await b.app.inject({ method: "POST", url: `/api/runs/${run}/events`, headers: h, payload: { eventId: `${run}:run_failed`, kind: "run_failed", gameId: "crypt-runner" } });

    await b.app.close(); // flushes and removes the WAL
    const files = filesUnder(b.dataDir);
    expect(files.some((f) => f.endsWith("haunted-lab.sqlite"))).toBe(true);
    const needle = Buffer.from(key, "utf8");
    for (const f of files) expect(readFileSync(f).includes(needle)).toBe(false);
  });
});

describe("region validation at the API", () => {
  it.each([["evil.example#"], ["x@evil.example:443/"], ["us-east-1/../x"], ["us-east-1 "]])("rejects region %j", async (region) => {
    const b = await boot();
    const h = { host: "127.0.0.1", "x-session-token": b.sessionToken };
    const res = await b.app.inject({ method: "POST", url: "/api/config", headers: h, payload: { region } });
    expect(res.statusCode).toBe(400);
    expect((await b.app.inject({ method: "GET", url: "/api/config", headers: h })).json().region).toBeNull();
  });

  it("accepts a real region name", async () => {
    const b = await boot();
    const h = { host: "127.0.0.1", "x-session-token": b.sessionToken };
    const res = await b.app.inject({ method: "POST", url: "/api/config", headers: h, payload: { region: "ap-southeast-2" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().region).toBe("ap-southeast-2");
  });
});

describe("offline mode makes zero outbound requests", () => {
  it("flavor and the connection test never call fetch while offline, even with a key", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const b = await boot();
    const h = { host: "127.0.0.1", "x-session-token": b.sessionToken };
    await b.app.inject({ method: "POST", url: "/api/config", headers: h, payload: { region: "us-east-1", modelId: "m" } });
    await b.app.inject({ method: "POST", url: "/api/credentials", headers: h, payload: { key: "fake-key" } });
    const flavor = await b.app.inject({
      method: "POST", url: "/api/flavor", headers: h, payload: { eventId: "e1", eventKind: "failure_taunt", eventSummary: "lost" },
    });
    expect(flavor.statusCode).toBe(200);
    expect(flavor.json().source).toBe("fallback");
    const test = await b.app.inject({ method: "POST", url: "/api/bedrock/test", headers: h, payload: {} });
    expect(test.statusCode).toBe(400);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});

describe("connection test gating (one in flight, 10 s cooldown, no retries)", () => {
  it("refuses a second test while one runs and during the cooldown", async () => {
    let t = 1_000_000;
    const b = await boot({ now: () => t });
    const h = { host: "127.0.0.1", "x-session-token": b.sessionToken };
    await b.app.inject({ method: "POST", url: "/api/config", headers: h, payload: { mode: "live", region: "us-east-1", modelId: "m" } });
    await b.app.inject({ method: "POST", url: "/api/credentials", headers: h, payload: { key: "fake-key" } });

    let release: (r: Response) => void = () => {};
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    const first = b.app.inject({ method: "POST", url: "/api/bedrock/test", headers: h, payload: {} });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    const during = await b.app.inject({ method: "POST", url: "/api/bedrock/test", headers: h, payload: {} });
    expect(during.json()).toMatchObject({ ok: false, category: "throttled" });

    release(new Response(JSON.stringify({ usage: { inputTokens: 1, outputTokens: 1 } }), { status: 200 }));
    expect((await first).json()).toMatchObject({ ok: true, category: "ok" });

    t += 9_999;
    const cooling = await b.app.inject({ method: "POST", url: "/api/bedrock/test", headers: h, payload: {} });
    expect(cooling.json()).toMatchObject({ ok: false, category: "throttled" });
    expect(cooling.json().message.length).toBeGreaterThan(0);

    fetchSpy.mockImplementation(async () => new Response("{}", { status: 200 }));
    t += 2;
    const after = await b.app.inject({ method: "POST", url: "/api/bedrock/test", headers: h, payload: {} });
    expect(after.json()).toMatchObject({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2); // never retried, never sent while refused
  });
});

describe("flavor input is bounded and the fallback is total", () => {
  const persona = loadAllContent().persona;

  it.each([["constructor"], ["__proto__"]])("eventKind %j returns the authored fallback (200, not 500)", async (eventKind) => {
    const b = await boot();
    const res = await b.app.inject({
      method: "POST", url: "/api/flavor", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
      payload: { eventId: "evt-c", eventKind, eventSummary: "x" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ source: "fallback", line: fallbackLine(persona, "failure_taunt", "evt-c").line });
  });

  it.each([
    [{ eventKind: "toString" }],
    [{ eventKind: "k".repeat(65) }],
    [{ eventKind: "has space" }],
    [{ eventId: "e".repeat(121) }],
    [{ costumeId: "c".repeat(33) }],
    [{ difficulty: "d".repeat(33) }],
    [{ eventSummary: "s".repeat(201) }],
  ])("rejects out-of-bounds field %j with 400", async (override) => {
    const b = await boot();
    const res = await b.app.inject({
      method: "POST", url: "/api/flavor", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
      payload: { eventId: "evt", eventKind: "failure_taunt", eventSummary: "x", ...override },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a body over 4096 bytes with 413", async () => {
    const b = await boot();
    const res = await b.app.inject({
      method: "POST", url: "/api/flavor", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken },
      payload: { eventId: "evt", eventKind: "failure_taunt", eventSummary: "x", pad: "p".repeat(5000) },
    });
    expect(res.statusCode).toBe(413);
  });
});

describe("shutdown", () => {
  it("app.close() closes the database", async () => {
    const closeSpy = vi.spyOn(Database.prototype, "close");
    const b = await buildServer({ dataDir: freshDir() });
    await b.app.ready();
    await b.app.inject({ method: "GET", url: "/api/profile", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken } });
    const dir = b.config.dataDir;
    expect(existsSync(join(dir, "haunted-lab.sqlite-wal"))).toBe(true);
    await b.app.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, "haunted-lab.sqlite-wal"))).toBe(false);
  });
});

describe("rate limit", () => {
  it("counts API calls only, so loading the page and its scripts never locks the player out", async () => {
    const b = await boot();
    for (let i = 0; i < 260; i++) {
      const res = await b.app.inject({ method: "GET", url: i % 2 ? "/" : "/core.js", headers: { host: "127.0.0.1" } });
      expect(res.statusCode).not.toBe(429);
    }
    const api = await b.app.inject({ method: "GET", url: "/api/profile", headers: { host: "127.0.0.1", "x-session-token": b.sessionToken } });
    expect(api.statusCode).toBe(200);
  });

  it("still limits API calls, including encoded /api paths", async () => {
    const b = await boot();
    const codes = new Set<number>();
    for (let i = 0; i < 245; i++) {
      const url = i % 2 ? "/%61pi/profile" : "/api/profile";
      codes.add((await b.app.inject({ method: "GET", url, headers: { host: "127.0.0.1", "x-session-token": b.sessionToken } })).statusCode);
    }
    expect(codes.has(429)).toBe(true);
  });
});
