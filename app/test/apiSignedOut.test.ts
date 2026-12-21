import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, SIGNED_OUT_EVENT } from "../src/lib/api";

vi.mock("aws-amplify/auth", () => ({ fetchAuthSession: async () => ({ tokens: undefined }) }));

/**
 * A 401 from the API means this browser's sign-in is gone -- revoked by Sign
 * out everywhere on another device, or by an administrator. The client says so
 * on `window` for AuthContext to act on, and still throws, so the call that
 * found out fails like any other.
 */
describe("api() and a revoked sign-in", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const respond = (status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ error: "You have been signed out" }), { status })
      )
    );

  it("announces a 401 and throws it", async () => {
    respond(401);
    const heard = vi.fn();
    window.addEventListener(SIGNED_OUT_EVENT, heard);

    await expect(api("/me")).rejects.toBeInstanceOf(ApiError);
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener(SIGNED_OUT_EVENT, heard);
  });

  it("says nothing for a 403, which is about the route and not the sign-in", async () => {
    respond(403);
    const heard = vi.fn();
    window.addEventListener(SIGNED_OUT_EVENT, heard);

    await expect(api("/admin/users")).rejects.toBeInstanceOf(ApiError);
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener(SIGNED_OUT_EVENT, heard);
  });
});
