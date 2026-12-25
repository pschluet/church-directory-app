import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { LOADING_SCREEN_PRESETS } from "@shared";
import { LAUNCH_SCREEN_MS, LaunchScreen, resetLaunchScreen } from "../src/components/LaunchScreen";
import { rememberLoadingScreen } from "../src/lib/loadingScreen";

/** The church's loading screen, over the app while it opens. */

const GREETING = "Christ is Born!";
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetLaunchScreen();
  rememberLoadingScreen(LOADING_SCREEN_PRESETS.CHRISTMAS);
});
afterEach(() => vi.useRealTimers());

function open(props: Partial<Parameters<typeof LaunchScreen>[0]> = {}) {
  const ui = (p: typeof props) => (
    <StrictMode>
      <LaunchScreen ready={false} cancelled={false} {...p} />
    </StrictMode>
  );
  const view = render(ui(props));
  return { ...view, update: (next: typeof props) => view.rerender(ui(next)) };
}

describe("LaunchScreen", () => {
  it("stays its minimum time even when the app is ready at once", () => {
    open({ ready: true });
    advance(LAUNCH_SCREEN_MS - 50);
    expect(screen.getByText(GREETING)).toBeInTheDocument();
    advance(100);
    advance(400);
    expect(screen.queryByText(GREETING)).toBeNull();
  });

  it("waits for the app when that takes longer", () => {
    const { update } = open();
    advance(LAUNCH_SCREEN_MS * 3);
    expect(screen.getByText(GREETING)).toBeInTheDocument();
    update({ ready: true });
    advance(400);
    expect(screen.queryByText(GREETING)).toBeNull();
  });

  it("goes on a tap, a key, or when something underneath needs seeing", () => {
    for (const dismiss of [
      () => fireEvent.click(screen.getByRole("button", { name: "Skip the loading screen" })),
      () => fireEvent.keyDown(document, { key: "a" }),
    ]) {
      resetLaunchScreen();
      const { unmount } = open();
      dismiss();
      advance(400);
      expect(screen.queryByText(GREETING)).toBeNull();
      unmount();
    }
    resetLaunchScreen();
    open({ cancelled: true });
    advance(400);
    expect(screen.queryByText(GREETING)).toBeNull();
  });

  it("shows once per launch", () => {
    open().unmount();
    open();
    expect(screen.queryByText(GREETING)).toBeNull();
  });

  it("shows nothing when none was chosen, or what was stored makes no sense", () => {
    for (const stored of [null, "not json", '{"greeting":"Hi"}']) {
      resetLaunchScreen();
      if (stored === null) rememberLoadingScreen(null);
      else localStorage.setItem("directory.loadingScreen", stored);
      const { unmount } = open();
      expect(screen.queryByRole("status")).toBeNull();
      unmount();
    }
  });
});
