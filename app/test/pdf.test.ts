import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has neither workers nor canvas, so pdf.js is stood in for here.
const pdfjs = vi.hoisted(() => ({
  GlobalWorkerOptions: { workerPort: null as unknown },
  getDocument: vi.fn(),
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => pdfjs);

class FakeWorker {
  static started: FakeWorker[] = [];
  terminated = false;
  constructor() {
    FakeWorker.started.push(this);
  }
  terminate() {
    this.terminated = true;
  }
}

function openable(pages = 1, getAnnotations: () => Promise<unknown[]> = async () => []) {
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({
      width: 100 * scale,
      height: 150 * scale,
      // A PDF measures up from the bottom of the page.
      convertToViewportPoint: (x: number, y: number) => [x * scale, (150 - y) * scale],
    }),
    render: () => ({ promise: Promise.resolve() }),
    getAnnotations,
  };
  return {
    promise: Promise.resolve({
      numPages: pages,
      getPage: async () => page,
      getDestination: async (name: string) => (name === "second" ? [{ num: 7, gen: 0 }] : null),
      getPageIndex: async () => 1,
    }),
    destroy: vi.fn(),
  };
}

function broken() {
  const promise = Promise.reject(new Error("Worker was terminated"));
  promise.catch(() => {});
  return { promise, destroy: vi.fn() };
}

async function freshModule() {
  vi.resetModules();
  return import("../src/lib/pdf");
}

describe("renderPdfPages", () => {
  beforeEach(() => {
    FakeWorker.started = [];
    pdfjs.getDocument.mockReset();
    pdfjs.GlobalWorkerOptions.workerPort = null;
    vi.stubGlobal("Worker", FakeWorker);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shares one worker between documents that open fine", async () => {
    const { renderPdfPages } = await freshModule();
    pdfjs.getDocument.mockImplementation(() => openable(2));
    const container = document.createElement("div");
    const signal = new AbortController().signal;

    await renderPdfPages(new ArrayBuffer(8), container, 300, signal, () => {});
    await renderPdfPages(new ArrayBuffer(8), container, 300, signal, () => {});

    expect(FakeWorker.started).toHaveLength(1);
  });

  it("starts a new worker and tries again when the old one has died", async () => {
    const { renderPdfPages } = await freshModule();
    pdfjs.getDocument.mockImplementationOnce(broken).mockImplementation(() => openable(2));
    const container = document.createElement("div");
    const first = vi.fn();

    const pages = await renderPdfPages(
      new ArrayBuffer(8),
      container,
      300,
      new AbortController().signal,
      first
    );

    expect(pages).toBe(2);
    expect(container.querySelectorAll("canvas")).toHaveLength(2);
    expect(first).toHaveBeenCalledTimes(1);
    expect(FakeWorker.started).toHaveLength(2);
    expect(FakeWorker.started[0]?.terminated).toBe(true);
    expect(pdfjs.GlobalWorkerOptions.workerPort).toBe(FakeWorker.started[1]);
  });

  it("gives up after the retry fails too, leaving a fresh worker for next time", async () => {
    const { renderPdfPages } = await freshModule();
    pdfjs.getDocument.mockImplementation(broken);
    const container = document.createElement("div");
    const signal = new AbortController().signal;

    await expect(
      renderPdfPages(new ArrayBuffer(8), container, 300, signal, () => {})
    ).rejects.toThrow();
    expect(FakeWorker.started).toHaveLength(2);

    pdfjs.getDocument.mockImplementation(() => openable());
    await renderPdfPages(new ArrayBuffer(8), container, 300, signal, () => {});
    expect(FakeWorker.started).toHaveLength(2);
  });

  it("does not wait forever on a worker that never answers", async () => {
    vi.useFakeTimers();
    const { renderPdfPages, OPEN_TIMEOUT_MS } = await freshModule();
    const silent = { promise: new Promise(() => {}), destroy: vi.fn() };
    pdfjs.getDocument.mockImplementationOnce(() => silent).mockImplementation(() => openable());

    const result = renderPdfPages(
      new ArrayBuffer(8),
      document.createElement("div"),
      300,
      new AbortController().signal,
      () => {}
    );
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);

    await expect(result).resolves.toBe(1);
    expect(silent.destroy).toHaveBeenCalled();
    expect(FakeWorker.started).toHaveLength(2);
  });

  it("does not retry once the viewer has been closed", async () => {
    const { renderPdfPages } = await freshModule();
    const controller = new AbortController();
    pdfjs.getDocument.mockImplementation(() => {
      controller.abort();
      return broken();
    });

    await expect(
      renderPdfPages(
        new ArrayBuffer(8),
        document.createElement("div"),
        300,
        controller.signal,
        () => {}
      )
    ).rejects.toThrow();
    expect(pdfjs.getDocument).toHaveBeenCalledTimes(1);
    expect(FakeWorker.started).toHaveLength(1);
  });

  async function renderWithLinks(getAnnotations: () => Promise<unknown[]>, pages = 1) {
    const { renderPdfPages } = await freshModule();
    pdfjs.getDocument.mockImplementation(() => openable(pages, getAnnotations));
    const container = document.createElement("div");
    await renderPdfPages(
      new ArrayBuffer(8),
      container,
      300,
      new AbortController().signal,
      () => {}
    );
    return container;
  }

  it("lays a web link over the place it has on the page", async () => {
    const container = await renderWithLinks(async () => [
      { subtype: "Link", rect: [10, 120, 60, 135], url: "https://example.org/" },
      // What pdf.js leaves of an address it refuses, such as `javascript:`.
      { subtype: "Link", rect: [10, 20, 60, 35], unsafeUrl: "javascript:alert(1)" },
      { subtype: "Text", rect: [0, 0, 10, 10] },
    ]);

    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    const link = links[0];
    expect(link?.href).toBe("https://example.org/");
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toBe("noopener noreferrer");
    expect(link?.style.left).toBe("10%");
    expect(link?.style.top).toBe("10%");
    expect(link?.style.width).toBe("50%");
    expect(link?.style.height).toBe("10%");
  });

  it("scrolls to the page a link within the document leads to", async () => {
    const container = await renderWithLinks(
      async () => [
        { subtype: "Link", rect: [0, 0, 10, 10], dest: "second" },
        { subtype: "Link", rect: [0, 20, 10, 30], dest: "missing" },
      ],
      2
    );

    const buttons = container.children[0]?.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons?.[0]?.getAttribute("aria-label")).toBe("Go to page 2");
    const scrolled = vi.fn();
    (container.children[1] as HTMLElement).scrollIntoView = scrolled;
    buttons?.[0]?.click();
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("still shows a document whose links cannot be read", async () => {
    const container = await renderWithLinks(async () => {
      throw new Error("Bad annotation");
    }, 2);
    expect(container.querySelectorAll("canvas")).toHaveLength(2);
    expect(FakeWorker.started).toHaveLength(1);
  });
});
