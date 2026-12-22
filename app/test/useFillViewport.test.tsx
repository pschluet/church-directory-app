import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { useFillViewport } from "../src/components/useFillViewport";

/**
 * The map's height.
 *
 * The bug this replaced: `h-[70vh]` plus a header measuring up to 232px plus
 * the page's padding and heading does not fit in 100vh, so the bottom of the
 * map sat below the fold on every desktop. These cases are the arithmetic, and
 * the two things that made a `calc()` unworkable — a viewport that iOS reports
 * two ways, and a page that changes height above the element.
 */

function Probe({
  top,
  gap,
  min,
  holdWhileTyping,
  clearHomeIndicator,
  alignToBar,
}: {
  top: number;
  gap?: number;
  min?: number;
  holdWhileTyping?: boolean;
  clearHomeIndicator?: boolean;
  alignToBar?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const height = useFillViewport(ref, {
    gap,
    min,
    holdWhileTyping,
    clearHomeIndicator,
    alignToBar,
  });
  return (
    <div
      ref={(node) => {
        if (node) node.getBoundingClientRect = () => ({ top }) as DOMRect;
        ref.current = node;
      }}
      data-testid="probe"
      data-height={height ?? "none"}
    />
  );
}

const measured = () => screen.getByTestId("probe").dataset.height;

describe("useFillViewport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fills from the element down to the bottom of the window", () => {
    vi.stubGlobal("innerHeight", 900);
    render(<Probe top={300} />);
    // 900 - 300 - 24 of breathing room.
    expect(measured()).toBe("576");
  });

  it("honours the gap it was given", () => {
    vi.stubGlobal("innerHeight", 900);
    render(<Probe top={300} gap={0} />);
    expect(measured()).toBe("600");
  });

  it("prefers the visual viewport, which is what iOS actually shows", () => {
    // `innerHeight` counts the strip the address bar sits over, so sizing to it
    // puts the bottom of the map behind browser chrome.
    vi.stubGlobal("innerHeight", 900);
    vi.stubGlobal("visualViewport", {
      height: 700,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    render(<Probe top={300} />);
    expect(measured()).toBe("376");
  });

  it("ends above the phone's bottom bar while that is showing", () => {
    const real = window.getComputedStyle.bind(window);
    vi.stubGlobal("getComputedStyle", (element: Element) =>
      (element as HTMLElement).style.cssText.includes("position: fixed")
        ? ({ paddingBottom: "84px" } as CSSStyleDeclaration)
        : real(element)
    );
    vi.stubGlobal("innerHeight", 900);
    document.documentElement.dataset.tabBar = "shown";
    try {
      render(<Probe top={300} />);
      // 900 - 300 - 24 - 84.
      expect(measured()).toBe("492");
    } finally {
      delete document.documentElement.dataset.tabBar;
    }
  });

  describe("alignToBar, for a message box that takes the bottom bar's place", () => {
    function stubBarInset(paddingBottom: string) {
      const real = window.getComputedStyle.bind(window);
      vi.stubGlobal(
        "getComputedStyle",
        vi.fn((element: Element) => {
          const style = (element as HTMLElement).style;
          const probe = style?.position === "fixed" && style?.visibility === "hidden";
          // Only the probe is asked for `--app-tab-bar-inset`.
          return probe && style.cssText.includes("--app-tab-bar-inset")
            ? { paddingBottom }
            : real(element);
        })
      );
    }

    it("ends on the line the bar would rest on, not a gap and the whole home indicator", () => {
      vi.stubGlobal("innerHeight", 900);
      stubBarInset("26px");
      render(<Probe top={300} gap={0} alignToBar />);
      // 900 - 300 - 26.
      expect(measured()).toBe("574");
    });

    it("still adds the gap it was given", () => {
      vi.stubGlobal("innerHeight", 900);
      stubBarInset("26px");
      render(<Probe top={300} gap={4} alignToBar />);
      expect(measured()).toBe("570");
    });

    it("ignores the home indicator and the bar's clearance, which it replaces", () => {
      vi.stubGlobal("innerHeight", 900);
      stubBarInset("12px");
      document.documentElement.dataset.tabBar = "shown";
      try {
        render(<Probe top={300} gap={0} alignToBar clearHomeIndicator />);
        expect(measured()).toBe("588");
      } finally {
        delete document.documentElement.dataset.tabBar;
      }
    });
  });

  it("measures when the element turns up after the first render", () => {
    // A message pane is rendered once its messages have loaded. Nothing about the
    // window changes when it appears -- it is pulled up under the header rather
    // than pushing the page taller -- so the render that has it is the moment.
    vi.stubGlobal("innerHeight", 900);
    function Later() {
      const ref = useRef<HTMLDivElement>(null);
      const [loaded, setLoaded] = useState(false);
      const height = useFillViewport(ref, { gap: 0 });
      return (
        <>
          <button type="button" onClick={() => setLoaded(true)}>
            load
          </button>
          {loaded && (
            <div
              ref={(node) => {
                if (node) node.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
                ref.current = node;
              }}
              data-testid="later"
              data-height={height ?? "none"}
            />
          )}
        </>
      );
    }
    render(<Later />);
    act(() => screen.getByRole("button", { name: "load" }).click());
    expect(screen.getByTestId("later").dataset.height).toBe("800");
  });

  it("measures again when the page moves the element by changing the root's style", async () => {
    vi.stubGlobal("innerHeight", 900);
    let top = 300;
    function Moving() {
      const ref = useRef<HTMLDivElement>(null);
      const height = useFillViewport(ref, { gap: 0 });
      return (
        <div
          ref={(node) => {
            if (node) node.getBoundingClientRect = () => ({ top }) as DOMRect;
            ref.current = node;
          }}
          data-testid="moving"
          data-height={height ?? "none"}
        />
      );
    }
    render(<Moving />);
    expect(screen.getByTestId("moving").dataset.height).toBe("600");

    // What AppShell does when it has measured the header.
    top = 0;
    document.documentElement.style.setProperty("--app-header-height", "127px");
    try {
      await waitFor(() => expect(screen.getByTestId("moving").dataset.height).toBe("900"));
    } finally {
      document.documentElement.style.removeProperty("--app-header-height");
    }
  });

  describe("clearHomeIndicator, for a bar that sits at the bottom of the screen", () => {
    function stubInset(paddingBottom: string) {
      const real = window.getComputedStyle.bind(window);
      vi.stubGlobal(
        "getComputedStyle",
        vi.fn((element: Element) => {
          // Only the probe is position:fixed and hidden; everything else gets the real thing.
          const style = (element as HTMLElement).style;
          const probe = style?.position === "fixed" && style?.visibility === "hidden";
          return probe ? { paddingBottom } : real(element);
        })
      );
    }

    it("leaves room for the home indicator on top of the gap", () => {
      vi.stubGlobal("innerHeight", 900);
      stubInset("34px");
      render(<Probe top={300} gap={12} clearHomeIndicator />);
      // 900 - 300 - 12 - 34.
      expect(measured()).toBe("554");
    });

    it("adds nothing on a screen with no inset", () => {
      vi.stubGlobal("innerHeight", 900);
      stubInset("0px");
      render(<Probe top={300} gap={12} clearHomeIndicator />);
      expect(measured()).toBe("588");
    });

    it("treats an unreadable inset as none", () => {
      vi.stubGlobal("innerHeight", 900);
      stubInset("");
      render(<Probe top={300} gap={12} clearHomeIndicator />);
      expect(measured()).toBe("588");
    });

    it("ignores the inset unless asked", () => {
      vi.stubGlobal("innerHeight", 900);
      stubInset("34px");
      render(<Probe top={300} gap={12} />);
      expect(measured()).toBe("588");
    });

    it("does not leave its measuring element behind", () => {
      vi.stubGlobal("innerHeight", 900);
      stubInset("34px");
      render(<Probe top={300} clearHomeIndicator />);
      expect(document.body.querySelector('[style*="visibility: hidden"]')).toBeNull();
    });
  });

  describe("holdWhileTyping, for a phone's keyboard", () => {
    function Typing({ top }: { top: number }) {
      return (
        <>
          <Probe top={top} gap={0} min={50} holdWhileTyping />
          <textarea aria-label="message" />
        </>
      );
    }

    function stubViewport(touch: boolean) {
      const viewport = {
        height: 700,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      vi.stubGlobal("innerHeight", 900);
      vi.stubGlobal("visualViewport", viewport);
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({ matches: touch, addEventListener() {}, removeEventListener() {} }))
      );
      return viewport;
    }

    it("leaves the height alone while a field has focus on a touch screen", () => {
      const viewport = stubViewport(true);
      render(<Typing top={100} />);
      expect(measured()).toBe("600");

      screen.getByLabelText("message").focus();
      // The keyboard shrinks the visual viewport.
      viewport.height = 340;
      act(() => window.dispatchEvent(new Event("resize")));
      expect(measured()).toBe("600");
    });

    it("catches up once the field lets go and the keyboard has gone", async () => {
      vi.useFakeTimers();
      try {
        const viewport = stubViewport(true);
        render(<Typing top={100} />);
        screen.getByLabelText("message").focus();
        viewport.height = 340;
        act(() => window.dispatchEvent(new Event("resize")));
        expect(measured()).toBe("600");

        viewport.height = 700;
        act(() => {
          screen.getByLabelText("message").blur();
        });
        await act(() => vi.advanceTimersByTimeAsync(500));
        expect(measured()).toBe("600");

        viewport.height = 500;
        act(() => window.dispatchEvent(new Event("resize")));
        expect(measured()).toBe("400");
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps following the window on a laptop, where focus says nothing about it", () => {
      const viewport = stubViewport(false);
      render(<Typing top={100} />);
      screen.getByLabelText("message").focus();
      viewport.height = 500;
      act(() => window.dispatchEvent(new Event("resize")));
      expect(measured()).toBe("400");
    });
  });

  it("never collapses below a usable height", () => {
    // A short window, or an element pushed a long way down, would otherwise
    // give a map a few pixels tall or a negative one.
    vi.stubGlobal("innerHeight", 400);
    render(<Probe top={380} />);
    expect(measured()).toBe("320");
  });

  it("measures down the document, not down the viewport", () => {
    /*
     * `rect.top` alone shrinks as the page scrolls, so the map would shed
     * height every time somebody scrolled and grow it back on the way up.
     * Adding `scrollY` makes the answer a property of the layout instead.
     */
    vi.stubGlobal("innerHeight", 900);
    vi.stubGlobal("scrollY", 100);
    render(<Probe top={200} />);
    // The element is 300px down the document even though it is 200px down the
    // window, so the answer matches the unscrolled case.
    expect(measured()).toBe("576");
  });

  it("re-measures when the window changes size", () => {
    vi.stubGlobal("innerHeight", 900);
    render(<Probe top={300} />);
    expect(measured()).toBe("576");

    vi.stubGlobal("innerHeight", 700);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(measured()).toBe("376");
  });
});
