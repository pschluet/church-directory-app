/**
 * Starting a Claude Code routine -- a saved prompt that runs in its own cloud
 * session -- with some text for it to work on.
 *
 * Plain `fetch`, like geocoding.ts: one POST with one field. It leaves this VPC
 * over IPv6 like every other outside call (see services/push.ts), and the token
 * arrives in a KMS-encrypted environment variable for the reason
 * VAPID_PRIVATE_KEY does: Secrets Manager and SSM are unreachable from here.
 *
 * The endpoint has no idempotency key, so a repeated call is a second session.
 * Nothing here retries, and a failure that leaves the outcome unknown says so.
 *
 * CLAUDE_ROUTINE_MODE=local answers with a made-up session, so the feature can
 * be used on a laptop with no token.
 *
 * Never log the token or the text: the text is what members wrote.
 */

const MODE = (process.env.CLAUDE_ROUTINE_MODE ?? "anthropic") as "anthropic" | "local";
const ROUTINE_ID = process.env.CLAUDE_ROUTINE_ID ?? "";
const TOKEN = process.env.CLAUDE_ROUTINE_TOKEN ?? "";

/** The endpoint's own cap on `text`. */
export const CLAUDE_ROUTINE_TEXT_MAX = 65_536;

/** Half the API Lambda's 20s, so a slow answer is still recorded as one. */
const TIMEOUT_MS = 10_000;

export const CLAUDE_ROUTINE_FAILURES = [
  /** No routine on this deployment. */
  "not_configured",
  /** Refused outright: a revoked token, a deleted or paused routine. Nothing started. */
  "rejected",
  /** Too many runs this hour. Nothing started. */
  "rate_limited",
  /** Timeout, network error, 5xx, or an answer that made no sense. May have started. */
  "unknown",
] as const;
export type ClaudeRoutineFailure = (typeof CLAUDE_ROUTINE_FAILURES)[number];

export type ClaudeRoutineResult =
  | { ok: true; sessionId: string; sessionUrl: string }
  | { ok: false; reason: ClaudeRoutineFailure };

export function isClaudeRoutineConfigured(): boolean {
  return MODE === "local" || Boolean(ROUTINE_ID && TOKEN);
}

/** Fails at start-up on half a configuration, as `assertPushConfig` does. */
export function assertClaudeRoutineConfig(): void {
  if (MODE === "local") return;
  if (Boolean(ROUTINE_ID) !== Boolean(TOKEN)) {
    throw new Error(
      "The Claude routine is half-configured: CLAUDE_ROUTINE_ID and CLAUDE_ROUTINE_TOKEN " +
        "must be set together"
    );
  }
}

/** Only ever a claude.ai page: this becomes a link a super admin clicks. */
function isSessionUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "claude.ai";
  } catch {
    return false;
  }
}

export async function startClaudeRoutine(text: string): Promise<ClaudeRoutineResult> {
  if (MODE === "local") {
    const sessionId = `session_local_${Date.now()}`;
    return { ok: true, sessionId, sessionUrl: `https://claude.ai/code/${sessionId}` };
  }
  if (!isClaudeRoutineConfigured()) return { ok: false, reason: "not_configured" };

  try {
    const response = await fetch(
      `https://api.anthropic.com/v1/claude_code/routines/${encodeURIComponent(ROUTINE_ID)}/fire`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "experimental-cc-routine-2026-04-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    if (!response.ok) {
      console.error("Claude routine refused the request", response.status);
      if (response.status === 429) return { ok: false, reason: "rate_limited" };
      return { ok: false, reason: response.status < 500 ? "rejected" : "unknown" };
    }
    const body = (await response.json()) as {
      claude_code_session_id?: unknown;
      claude_code_session_url?: unknown;
    } | null;
    if (
      typeof body?.claude_code_session_id !== "string" ||
      !isSessionUrl(body.claude_code_session_url)
    ) {
      console.error("Claude routine answered without a session link");
      return { ok: false, reason: "unknown" };
    }
    return {
      ok: true,
      sessionId: body.claude_code_session_id,
      sessionUrl: body.claude_code_session_url,
    };
  } catch (err) {
    // The name alone: "TimeoutError", or "TypeError" for a failed connection,
    // whose cause code says which kind.
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    console.error("Claude routine could not be reached", (err as Error).name, cause ?? "");
    return { ok: false, reason: "unknown" };
  }
}
