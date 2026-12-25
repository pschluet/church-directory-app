import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { LOADING_SCREEN_PRESETS, type LoadingScreenExit } from "@shared";
import {
  EXIT_MS,
  LaunchScreen,
  QUICK_EXIT_MS,
  resetLaunchScreen,
} from "../src/components/LaunchScreen";
import { rememberLoadingScreen } from "../src/lib/loadingScreen";

/** The church's loading screen, over the app while it opens. */

const GREETING = "Christ is Born!";
const remember = (seconds: number, exit: LoadingScreenExit = "FADE") =>
  rememberLoadingScreen({ ...LOADING_SCREEN_PRESETS.CHRISTMAS, seconds, exit });
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetLaunchScreen();
  remember(4);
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
  const shown = () => screen.queryByText(GREETING) !== null;
  const leaving = () => screen.getByText(GREETING).closest("[data-leaving]") !== null;

  it("stays the church's chosen time even when the app is ready, then fades out", () => {
    open({ ready: true });
    advance(3950);
    expect(leaving()).toBe(false);
    advance(100);
    expect(leaving()).toBe(true);
    advance(EXIT_MS - 100);
    expect(shown()).toBe(true);
    advance(100);
    expect(shown()).toBe(false);
  });

  it("stays three seconds on a device that remembers one from before the setting", () => {
    const { name: _, ...design } = LOADING_SCREEN_PRESETS.CHRISTMAS;
    localStorage.setItem("directory.loadingScreen", JSON.stringify(design));
    open({ ready: true });
    advance(2950);
    expect(leaving()).toBe(false);
    advance(100);
    expect(leaving()).toBe(true);
  });

  it("goes the moment the app is ready when set to as fast as possible", () => {
    remember(0);
    const { update } = open();
    advance(500);
    expect(leaving()).toBe(false);
    update({ ready: true });
    expect(leaving()).toBe(true);
    advance(QUICK_EXIT_MS);
    expect(shown()).toBe(false);
  });

  it("waits for the app when that takes longer", () => {
    const { update } = open();
    advance(12_000);
    expect(leaving()).toBe(false);
    update({ ready: true });
    advance(EXIT_MS);
    expect(shown()).toBe(false);
  });

  it("goes the way the church chose, or with no animation at all", () => {
    remember(1, "SLIDE");
    const { unmount } = open({ ready: true });
    advance(1000);
    expect(screen.getByText(GREETING).closest("[data-leaving]")).toHaveAttribute(
      "data-leaving",
      "SLIDE"
    );
    unmount();

    resetLaunchScreen();
    remember(1, "NONE");
    open({ ready: true });
    advance(1000);
    advance(1);
    expect(shown()).toBe(false);
  });

  it("does not let a key cut short a fade already under way", () => {
    open({ ready: true });
    advance(4000);
    fireEvent.keyDown(document, { key: "a" });
    advance(QUICK_EXIT_MS + 50);
    expect(shown()).toBe(true);
  });

  it("goes on a tap, a key, or when something underneath needs seeing", () => {
    for (const dismiss of [
      () => fireEvent.click(screen.getByRole("button", { name: "Skip the loading screen" })),
      () => fireEvent.keyDown(document, { key: "a" }),
    ]) {
      resetLaunchScreen();
      const { unmount } = open();
      dismiss();
      advance(QUICK_EXIT_MS);
      expect(screen.queryByText(GREETING)).toBeNull();
      unmount();
    }
    resetLaunchScreen();
    open({ cancelled: true });
    advance(QUICK_EXIT_MS);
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
