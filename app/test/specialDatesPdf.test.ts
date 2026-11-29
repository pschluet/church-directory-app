import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpecialDateOccurrenceDto, UpcomingDatesDto } from "@shared";
import { PAGE, type TextMeasure } from "../src/lib/eventFlyer";
import {
  FIT_ATTEMPTS,
  MARGIN,
  PAGINATED,
  type SpecialDatesLayout,
  downloadSpecialDatesPdf,
  formatWeekRange,
  specialDatesLayout,
} from "../src/lib/specialDatesPdf";
import { stubDownload } from "./utils";

/** Every character is half its font size wide, so wrapping is easy to predict. */
const fake: TextMeasure = {
  width: (text, size) => text.length * size * 0.5,
  split(text, maxWidth, size) {
    const perLine = Math.max(1, Math.floor(maxWidth / (size * 0.5)));
    const lines: string[] = [];
    let current = "";
    for (const word of text.split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (next.length > perLine && current) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
    return lines;
  },
};

let nextId = 0;
function entry(overrides: Partial<SpecialDateOccurrenceDto> = {}): SpecialDateOccurrenceDto {
  nextId++;
  return {
    id: `sd-${nextId}`,
    personId: `p-${nextId}`,
    personName: `Person Number ${nextId}`,
    relatedPersonId: null,
    relatedPersonName: null,
    type: "BIRTHDAY",
    month: 1,
    day: 1,
    year: null,
    yearCount: null,
    date: "2026-01-01",
    ...overrides,
  } as SpecialDateOccurrenceDto;
}

/** `dayCount` consecutive days from 2026-01-01, each with `perDay` entries. */
/** `dayCount` consecutive days from `first` (2026-01-01 by default), each with `perDay` entries. */
function range(dayCount: number, perDay: number, first = 1): UpcomingDatesDto {
  const days = Array.from({ length: dayCount }, (_, i) => {
    const date = new Date(2026, 0, first + i);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return { date: iso, dates: Array.from({ length: perDay }, () => entry({ date: iso })) };
  });
  return { start: days[0]!.date, end: days.at(-1)!.date, days };
}

function bodyLines(layout: SpecialDatesLayout) {
  return layout.pages.flatMap((page) => page.lines.filter((line) => line.column !== undefined));
}

/** Nothing crosses a margin, a column's edge, or the foot of the page. */
function expectInBounds(layout: SpecialDatesLayout) {
  for (const page of layout.pages) {
    for (const line of page.lines) {
      expect(line.y).toBeLessThanOrEqual(PAGE.height - MARGIN + 0.001);
      if (line.column === undefined) continue;
      const left = MARGIN + line.column * (layout.columnWidth + 18);
      expect(line.x).toBeGreaterThanOrEqual(left - 0.001);
      expect(line.x + fake.width(line.text, line.size)).toBeLessThanOrEqual(
        left + layout.columnWidth + 0.001
      );
    }
  }
}

describe("specialDatesLayout", () => {
  it("puts a short range on one page, one column, at full size", () => {
    const layout = specialDatesLayout(range(7, 2), "St. Nicholas", fake);
    expect(layout.pages).toHaveLength(1);
    expect(layout).toMatchObject({ fits: true, columns: 1, scale: 1 });
    expectInBounds(layout);

    const roles = layout.pages[0]!.lines.map((line) => line.role);
    expect(roles.filter((role) => role === "heading")).toHaveLength(7);
    expect(roles).not.toContain("footer");
    expect(layout.pages[0]!.lines.find((line) => line.role === "org")?.text).toBe("St. Nicholas");
  });

  it("uses more columns, then smaller type, to keep a longer range on one page", () => {
    const layout = specialDatesLayout(range(30, 3), "", fake);
    expect(layout.pages).toHaveLength(1);
    expect(layout.fits).toBe(true);
    expect(layout.columns > 1 || layout.scale < 1).toBe(true);
    expect(layout.scale).toBeGreaterThanOrEqual(FIT_ATTEMPTS.at(-1)!.scale);
    expectInBounds(layout);
    expect(bodyLines(layout).filter((line) => line.role === "heading")).toHaveLength(30);
  });

  it("runs onto numbered pages at a readable size when one page is not enough", () => {
    const layout = specialDatesLayout(range(366, 3), "", fake);
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout).toMatchObject({ fits: false, ...PAGINATED });
    expectInBounds(layout);

    layout.pages.forEach((page, index) => {
      const footer = page.lines.find((line) => line.role === "footer");
      expect(footer?.text).toBe(`Page ${index + 1} of ${layout.pages.length}`);
      expect(page.lines[0]?.role).toBe(index === 0 ? "title" : "continued");
    });
    // Every entry is somewhere.
    expect(bodyLines(layout).filter((line) => line.role === "name")).toHaveLength(366 * 3);
  });

  it.each([false, true])(
    "never leaves a heading alone at the foot of a column (by week: %s)",
    (byWeek) => {
      // 2026-01-04 is a Sunday.
      const layout = specialDatesLayout(range(200, 2, 4), "", fake, { byWeek });
      expect(layout.pages.length).toBeGreaterThan(1);
      for (const page of layout.pages) {
        const columns = new Map<number, string[]>();
        for (const line of page.lines) {
          if (line.column === undefined) continue;
          columns.set(line.column, [...(columns.get(line.column) ?? []), line.role]);
        }
        for (const roles of columns.values())
          expect(["heading", "week"]).not.toContain(roles.at(-1));
      }
    }
  );

  it("groups by Sunday-to-Saturday week when asked, cutting the last week at the range's end", () => {
    // Sunday January 4 to Wednesday January 21: two full weeks and a partial one.
    const data = range(18, 1, 4);
    const layout = specialDatesLayout(data, "", fake, { byWeek: true });
    expect(layout.pages).toHaveLength(1);
    expectInBounds(layout);

    const lines = layout.pages[0]!.lines;
    const weeks = lines.filter((line) => line.role === "week").map((line) => line.text);
    expect(weeks).toEqual([
      "Week of January 4 – 10",
      "Week of January 11 – 17",
      "Week of January 18 – 21",
    ]);
    // Each week's days come after its own heading and before the next one.
    const roles = lines.filter((line) => line.role === "week" || line.role === "heading");
    expect(roles.map((line) => line.role)).toEqual([
      "week",
      ...Array(7).fill("heading"),
      "week",
      ...Array(7).fill("heading"),
      "week",
      ...Array(4).fill("heading"),
    ]);
  });

  it("says so for a week with nothing in it, rather than dropping the week", () => {
    const data = range(14, 1, 4);
    for (const day of data.days.slice(7)) day.dates = [];
    const layout = specialDatesLayout(data, "", fake, { byWeek: true });
    const lines = layout.pages[0]!.lines;
    expect(lines.filter((line) => line.role === "week")).toHaveLength(2);
    expect(lines.at(-1)).toMatchObject({ role: "empty", text: "Nothing this week." });
  });

  it("starts with a partial week when the range does not begin on a Sunday", () => {
    // Thursday January 1 to Saturday January 10.
    const layout = specialDatesLayout(range(10, 1), "", fake, { byWeek: true });
    const weeks = layout.pages[0]!.lines.filter((line) => line.role === "week");
    expect(weeks.map((line) => line.text)).toEqual([
      "Week of January 1 – 3",
      "Week of January 4 – 10",
    ]);
  });

  it("keeps week headings inside their column, wrapping them when it must", () => {
    // A year, so the layout is at its narrowest; and a week across a month end,
    // the longest heading there is.
    const layout = specialDatesLayout(range(366, 3, 4), "", fake, { byWeek: true });
    expectInBounds(layout);
    const texts = bodyLines(layout)
      .filter((line) => line.role === "week")
      .map((line) => line.text);
    expect(texts).toContain("Week of January 25 – 31");
    expect(texts.some((text) => text.includes("January 25 – 31"))).toBe(true);
  });

  it("names both months for a week across a month end", () => {
    expect(formatWeekRange("2026-11-29", "2026-12-05")).toBe("November 29 – December 5");
    expect(formatWeekRange("2026-12-27", "2026-12-31")).toBe("December 27 – 31");
    expect(formatWeekRange("2026-12-31", "2026-12-31")).toBe("December 31");
  });

  it("does not group by week unless asked", () => {
    const layout = specialDatesLayout(range(14, 1, 4), "", fake);
    expect(layout.pages[0]!.lines.some((line) => line.role === "week")).toBe(false);
  });

  it("names both people on an anniversary and keeps the detail", () => {
    const layout = specialDatesLayout(
      {
        start: "2026-06-01",
        end: "2026-06-01",
        days: [
          {
            date: "2026-06-01",
            dates: [
              entry({
                type: "ANNIVERSARY",
                personName: "Paul",
                relatedPersonName: "Sarah",
                relatedPersonId: "p-x",
                yearCount: 16,
              }),
            ],
          },
        ],
      },
      "",
      fake
    );
    const texts = layout.pages[0]!.lines.map((line) => line.text);
    expect(texts).toContain("Paul & Sarah");
    expect(texts.some((text) => text.includes("16 years married"))).toBe(true);
  });

  it("says so when the range is empty", () => {
    const layout = specialDatesLayout(
      { start: "2026-01-01", end: "2026-01-07", days: [{ date: "2026-01-01", dates: [] }] },
      "",
      fake
    );
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0]!.lines.at(-1)).toMatchObject({
      role: "empty",
      text: "Nothing in this range.",
    });
  });
});

describe("downloadSpecialDatesPdf", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("offers a PDF named for the range", async () => {
    const { create, clicked } = stubDownload();
    await downloadSpecialDatesPdf(range(7, 2), "St. Nicholas");

    const blob = create.mock.calls[0]?.[0] as Blob;
    expect(clicked()?.download).toBe("special-dates-2026-01-01-to-2026-01-07.pdf");
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBeGreaterThan(500);
  });
});
