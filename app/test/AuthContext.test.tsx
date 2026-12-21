import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { confirmSignIn, signIn } from "aws-amplify/auth";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "../src/context/AuthContext";
import { SIGNED_OUT_EVENT } from "../src/lib/api";
import { testQueryClient } from "./utils";

/**
 * Signing out, and the one thing it has to do besides forgetting the tokens.
 *
 * A device holds a single push subscription for the origin, so the row in
 * `push_subscriptions` belongs to whoever registered it. Leaving it behind on
 * sign-out is how a shared phone or parish tablet ends up showing the previous
 * member's notifications -- including an approver's, to somebody who cannot
 * approve. Hence the DELETE, and hence the ordering: it is an authenticated
 * call, so it cannot happen after Amplify has cleared the session.
 */

const amplifySignOut = vi.fn(() => Promise.resolve());
const order: string[] = [];
/** Whether Amplify reports a session on mount; most tests start signed out. */
const amplifySession = { signedIn: false };

vi.mock("aws-amplify/auth", () => ({
  signOut: () => {
    order.push("amplifySignOut");
    return amplifySignOut();
  },
  getCurrentUser: () =>
    amplifySession.signedIn
      ? Promise.resolve({ username: "member" })
      : Promise.reject(new Error("signed out")),
  fetchAuthSession: () =>
    Promise.resolve(
      amplifySession.signedIn
        ? { tokens: { idToken: { payload: { email: "member@test.example" } } } }
        : { tokens: undefined }
    ),
  signIn: vi.fn(),
  confirmSignIn: vi.fn(),
}));

vi.mock("aws-amplify/utils", () => ({
  Hub: { listen: () => () => undefined },
}));

const apiMock = vi.fn();

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    api: (...args: unknown[]) => {
      order.push("delete");
      return apiMock(...args);
    },
  };
});

const registeredSubscription = vi.fn<() => Promise<{ endpoint: string } | null>>();

vi.mock("../src/lib/push", () => ({
  registeredSubscription: () => registeredSubscription(),
}));

const ENDPOINT = "https://fcm.googleapis.test/abc";

function mount() {
  const queryClient = testQueryClient();
  const clear = vi.spyOn(queryClient, "clear");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
  return { ...renderHook(() => useAuth(), { wrapper }), clear };
}

describe("signOut", () => {
  beforeEach(() => {
    order.length = 0;
    apiMock.mockReset();
    apiMock.mockResolvedValue(undefined);
    amplifySignOut.mockClear();
    registeredSubscription.mockReset();
    registeredSubscription.mockResolvedValue({ endpoint: ENDPOINT });
  });

  it("unregisters this device before clearing the session", async () => {
    const { result } = mount();

    await result.current.signOut();

    expect(apiMock).toHaveBeenCalledWith("/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: ENDPOINT },
      withOrg: false,
    });
    // The DELETE needs a token, so this ordering is the point of the change.
    expect(order).toEqual(["delete", "amplifySignOut"]);
  });

  it("still signs out when the device could not be unregistered", async () => {
    apiMock.mockRejectedValue(new Error("offline"));
    const { result, clear } = mount();

    await result.current.signOut();

    expect(amplifySignOut).toHaveBeenCalled();
    expect(clear).toHaveBeenCalled();
    await waitFor(() => expect(result.current.status).toBe("signedOut"));
  });

  it("still signs out when the browser has no subscription to remove", async () => {
    registeredSubscription.mockResolvedValue(null);
    const { result } = mount();

    await result.current.signOut();

    expect(apiMock).not.toHaveBeenCalled();
    expect(amplifySignOut).toHaveBeenCalled();
  });

  it("still signs out when reading the subscription throws", async () => {
    registeredSubscription.mockRejectedValue(new Error("no service worker"));
    const { result } = mount();

    await result.current.signOut();

    expect(apiMock).not.toHaveBeenCalled();
    expect(amplifySignOut).toHaveBeenCalled();
  });
});

/**
 * Sign-in is Cognito's custom auth flow with a 6-digit code. Short of the
 * attempt limit, a wrong code is not an error: Cognito just issues the same
 * challenge again, and only the last wrong code (or an expired session) fails.
 */
describe("sign-in", () => {
  const signInMock = vi.mocked(signIn);
  const confirmMock = vi.mocked(confirmSignIn);

  beforeEach(() => {
    signInMock.mockReset();
    confirmMock.mockReset();
    signInMock.mockResolvedValue({
      isSignedIn: false,
      nextStep: { signInStep: "CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE", additionalInfo: {} },
    } as Awaited<ReturnType<typeof signIn>>);
  });

  async function awaitingCode() {
    const view = mount();
    await waitFor(() => expect(view.result.current.status).toBe("signedOut"));
    await act(() => view.result.current.requestCode(" Someone@Example.com "));
    return view;
  }

  it("asks for a code through the custom auth flow", async () => {
    const { result } = await awaitingCode();

    expect(signInMock).toHaveBeenCalledWith({
      username: "someone@example.com",
      options: { authFlowType: "CUSTOM_WITHOUT_SRP" },
    });
    expect(result.current.status).toBe("awaitingCode");
  });

  it("stays on the code step after a wrong code that has tries left", async () => {
    confirmMock.mockResolvedValue({
      isSignedIn: false,
      nextStep: { signInStep: "CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE", additionalInfo: {} },
    } as Awaited<ReturnType<typeof confirmSignIn>>);
    const { result } = await awaitingCode();

    await act(() => result.current.submitCode("123456"));

    expect(result.current.status).toBe("awaitingCode");
    expect(result.current.error).toBe("That code is not right. Try again.");
  });

  it("goes back for a new code once the attempt is over", async () => {
    const err = new Error("Incorrect username or password.");
    err.name = "NotAuthorizedException";
    confirmMock.mockRejectedValue(err);
    const { result } = await awaitingCode();

    await act(() => result.current.submitCode("123456"));

    expect(result.current.status).toBe("signedOut");
    expect(result.current.error).toMatch(/Ask for a new one/);
  });
});

describe("signing out everywhere", () => {
  beforeEach(() => {
    order.length = 0;
    apiMock.mockReset();
    apiMock.mockResolvedValue(undefined);
    amplifySignOut.mockClear();
    registeredSubscription.mockReset();
    registeredSubscription.mockResolvedValue({ endpoint: ENDPOINT });
    amplifySession.signedIn = true;
  });

  it("asks the API, then clears this browser's session", async () => {
    const { result, clear } = mount();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));

    await act(() => result.current.signOutEverywhere());

    // One call: the server drops every push subscription itself, this
    // device's included, so there is no separate DELETE first.
    expect(apiMock).toHaveBeenCalledExactlyOnceWith("/me/sign-out-everywhere", {
      method: "POST",
      withOrg: false,
    });
    expect(amplifySignOut).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalled();
    expect(result.current.status).toBe("signedOut");
  });

  it("keeps the session when the API refuses", async () => {
    apiMock.mockRejectedValue(new Error("Something went wrong"));
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));

    await expect(act(() => result.current.signOutEverywhere())).rejects.toThrow();
    expect(amplifySignOut).not.toHaveBeenCalled();
    expect(result.current.status).toBe("signedIn");
  });

  it("signs this browser out, once, when the API says its sign-in was revoked", async () => {
    const { result, clear } = mount();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));

    // A page load's worth of requests all answering 401 at once.
    act(() => {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    });

    await waitFor(() => expect(result.current.status).toBe("signedOut"));
    expect(amplifySignOut).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalled();
    expect(result.current.error).toMatch(/you have been signed out/i);
    // No push DELETE: it would only answer 401 again.
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("ignores the event when nobody is signed in", async () => {
    amplifySession.signedIn = false;
    const { result } = mount();
    await waitFor(() => expect(result.current.status).toBe("signedOut"));

    act(() => {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    });
    expect(amplifySignOut).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });
});
