/**
 * Renders a PDF's pages to canvases, for the in-app document viewer.
 *
 * pdf.js is roughly a megabyte, so it is only ever loaded through the dynamic
 * import below -- nobody pays for it until they open a PDF. The legacy build,
 * not the modern one: the modern build leans on very recent JavaScript, and
 * an installed app on an iPhone runs whatever iOS that phone has.
 *
 * Each page is drawn `width` CSS pixels wide, at up to twice that in device
 * pixels, and appended to `container` in order. A canvas is only a picture, so
 * the page's links are laid over it as real ones.
 */

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDocument = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDocument["getPage"]>>;

/** How long opening a document may take before the worker is presumed dead. */
export const OPEN_TIMEOUT_MS = 10_000;

/*
 * The worker every document shares, until one fails.
 *
 * It used to be started once and kept for good. But iOS can kill a worker --
 * under memory pressure, typically -- and a dead worker stays dead: every PDF
 * after it failed to open, ones that had opened fine before included, until
 * the member swiped the whole app closed. So a failed render throws the
 * worker away, and the next attempt starts a new one.
 */
let worker: Worker | null = null;

function startWorker(pdfjs: PdfJs): void {
  worker?.terminate();
  /*
   * A Worker built by Vite (the `new URL(..., import.meta.url)` form), not
   * pdf.js's own `workerSrc`: that would ship the worker as a `.mjs` file,
   * and the deploy's S3 sync does not reliably serve `.mjs` as JavaScript --
   * which a module worker refuses to run. Vite emits this one as `.js`.
   */
  worker = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), {
    type: "module",
  });
  pdfjs.GlobalWorkerOptions.workerPort = worker;
}

export async function renderPdfPages(
  data: ArrayBuffer,
  container: HTMLElement,
  width: number,
  signal: AbortSignal,
  onFirstPage: () => void
): Promise<number> {
  const pdfjs: PdfJs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!worker) startWorker(pdfjs);
  try {
    return await draw(pdfjs, data, container, width, signal, onFirstPage);
  } catch (error) {
    if (signal.aborted) throw error;
    // Most likely the worker, not the file: one more go on a fresh one.
    console.error("PDF render failed; retrying with a new worker", error);
    startWorker(pdfjs);
    container.replaceChildren();
    return await draw(pdfjs, data, container, width, signal, onFirstPage);
  }
}

async function draw(
  pdfjs: PdfJs,
  data: ArrayBuffer,
  container: HTMLElement,
  width: number,
  signal: AbortSignal,
  onFirstPage: () => void
): Promise<number> {
  // A copy: pdf.js transfers the bytes it is given, and a retry needs them.
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) });
  const destroy = () => void task.destroy();
  signal.addEventListener("abort", destroy);
  try {
    // A dead worker may never answer at all, which would spin forever.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pdf = await Promise.race([
      task.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("PDF worker did not respond")), OPEN_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));

    // Sharp on a retina screen without drawing absurdly large canvases.
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    for (let number = 1; number <= pdf.numPages; number++) {
      if (signal.aborted) break;
      const page = await pdf.getPage(number);
      const unscaled = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (width / unscaled.width) * pixelRatio });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.className = "block w-full bg-white shadow";
      canvas.setAttribute("aria-label", `Page ${number} of ${pdf.numPages}`);
      canvas.setAttribute("role", "img");
      const sheet = document.createElement("div");
      sheet.className = "relative";
      sheet.append(canvas);
      container.append(sheet);
      await page.render({ canvas, viewport }).promise;
      // Shown as soon as there is a page to look at, not after the last one.
      if (number === 1) onFirstPage();
      try {
        await addLinks(pdf, page, sheet, container);
      } catch (error) {
        // The page itself is drawn: better without its links than not at all.
        if (!signal.aborted) console.error(`Could not add the links on page ${number}`, error);
      }
    }
    return pdf.numPages;
  } catch (error) {
    destroy();
    throw error;
  } finally {
    signal.removeEventListener("abort", destroy);
  }
}

/** The parts of a pdf.js link annotation used here; pdf.js types them as `any`. */
interface LinkAnnotation {
  subtype: string;
  /** Left, bottom, right and top, in the PDF's own units. */
  rect: number[];
  /**
   * Only set for an absolute http(s), ftp, mailto or tel address: pdf.js drops
   * the rest, so a `javascript:` link in a file never gets this far.
   */
  url?: string;
  /** A place in this same document, or the name of one. */
  dest?: string | unknown[] | null;
}

/**
 * Lays a page's links over its canvas, placed in percentages so they stay put
 * when the canvas is scaled.
 *
 * On a phone a line of a letter-size page is only some 7 pixels tall, so each
 * link reaches a little past its text (the `before:`). That reach sits beneath
 * every link's own box, so where links are stacked closely, a tap right on one
 * never opens its neighbour.
 */
async function addLinks(
  pdf: PdfDocument,
  page: PdfPage,
  sheet: HTMLElement,
  container: HTMLElement
): Promise<void> {
  const annotations: LinkAnnotation[] = await page.getAnnotations();
  const viewport = page.getViewport({ scale: 1 });
  const layer = document.createElement("div");
  layer.className = "pointer-events-none absolute inset-0 isolate overflow-hidden";
  sheet.append(layer);

  for (const { subtype, rect, url, dest } of annotations) {
    if (subtype !== "Link") continue;
    let link: HTMLElement;
    if (url) {
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.setAttribute("aria-label", url);
      link = anchor;
    } else {
      const index = dest ? await destinationPage(pdf, dest) : null;
      if (index === null) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", `Go to page ${index + 1}`);
      button.addEventListener("click", () => container.children[index]?.scrollIntoView());
      link = button;
    }

    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rect;
    // Two opposite corners; which is which depends on the page's rotation.
    const [ax, ay] = viewport.convertToViewportPoint(x1, y1) as [number, number];
    const [bx, by] = viewport.convertToViewportPoint(x2, y2) as [number, number];
    link.style.left = `${(Math.min(ax, bx) / viewport.width) * 100}%`;
    link.style.top = `${(Math.min(ay, by) / viewport.height) * 100}%`;
    link.style.width = `${(Math.abs(bx - ax) / viewport.width) * 100}%`;
    link.style.height = `${(Math.abs(by - ay) / viewport.height) * 100}%`;
    link.className =
      "pointer-events-auto absolute cursor-pointer rounded-xs before:absolute before:-inset-2 before:-z-10 hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent";
    layer.append(link);
  }
}

/** The index of the page a link within the document leads to, if it has one. */
async function destinationPage(pdf: PdfDocument, dest: string | unknown[]): Promise<number | null> {
  try {
    const target = (typeof dest === "string" ? await pdf.getDestination(dest) : dest)?.[0];
    if (typeof target === "number") return target;
    if (!target) return null;
    return await pdf.getPageIndex(target as Parameters<PdfDocument["getPageIndex"]>[0]);
  } catch {
    // It points nowhere; the page's other links still work.
    return null;
  }
}
