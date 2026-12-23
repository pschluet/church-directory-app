import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The routine client, without a network. Configuration is read at import, as in push.test.ts. */

const fetchMock = vi.fn();
const TOKEN = "test-token-not-real";

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  const all = {
    CLAUDE_ROUTINE_MODE: "anthropic",
    CLAUDE_ROUTINE_ID: "trig_test",
    CLAUDE_ROUTINE_TOKEN: TOKEN,
    ...env,
  };
  for (const [name, value] of Object.entries(all)) vi.stubEnv(name, value);
  return import("../src/services/claude-routine");
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("startClaudeRoutine", () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fires the routine with the text and returns the session", async () => {
    fetchMock.mockResolvedValue(
      answer({
        type: "routine_fire",
        claude_code_session_id: "session_1",
        claude_code_session_url: "https://claude.ai/code/session_1",
      })
    );
    const { startClaudeRoutine } = await load();
    expect(await startClaudeRoutine("hello")).toEqual({
      ok: true,
      sessionId: "session_1",
      sessionUrl: "https://claude.ai/code/session_1",
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/claude_code/routines/trig_test/fire");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      authorization: `Bearer ${TOKEN}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "experimental-cc-routine-2026-04-01",
      "content-type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({ text: "hello" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [401, "rejected"],
    [404, "rejected"],
    [429, "rate_limited"],
    [503, "unknown"],
  ])("reads a %i as %s", async (status, reason) => {
    fetchMock.mockResolvedValue(answer({ error: "no" }, status));
    const { startClaudeRoutine } = await load();
    expect(await startClaudeRoutine("hello")).toEqual({ ok: false, reason });
  });

  it.each(["https://evil.example/x", "http://claude.ai/x", "javascript:alert(1)", undefined])(
    "refuses %s as a session link",
    async (url) => {
      fetchMock.mockResolvedValue(
        answer({ claude_code_session_id: "session_1", claude_code_session_url: url })
      );
      const { startClaudeRoutine } = await load();
      expect(await startClaudeRoutine("hello")).toEqual({ ok: false, reason: "unknown" });
    }
  );

  it("reports a timeout as unknown, and logs neither the token nor the text", async () => {
    fetchMock.mockRejectedValue(
      new DOMException(`timed out ${TOKEN} private words`, "TimeoutError")
    );
    const { startClaudeRoutine } = await load();
    expect(await startClaudeRoutine("private words")).toEqual({ ok: false, reason: "unknown" });
    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("TimeoutError");
    expect(output).not.toContain(TOKEN);
    expect(output).not.toContain("private words");
  });

  it("calls nobody when it is not configured", async () => {
    const { startClaudeRoutine, isClaudeRoutineConfigured } = await load({
      CLAUDE_ROUTINE_ID: "",
      CLAUDE_ROUTINE_TOKEN: "",
    });
    expect(isClaudeRoutineConfigured()).toBe(false);
    expect(await startClaudeRoutine("hello")).toEqual({ ok: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to start half-configured", async () => {
    const { assertClaudeRoutineConfig } = await load({ CLAUDE_ROUTINE_TOKEN: "" });
    expect(() => assertClaudeRoutineConfig()).toThrow(/half-configured/);
  });
});
