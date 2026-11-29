import type { SpecialDateOccurrenceDto, UpcomingDatesDto } from "@shared";
import { downloadBlob } from "./download";
import {
  COLOR,
  type FlyerBox,
  type FlyerText,
  PAGE,
  type TextMeasure,
  pdfText,
  rgb,
} from "./eventFlyer";
import {
  addDaysIso,
  formatDayLabel,
  parseIsoDate,
  specialDateDetail,
  specialDateLabel,
  specialDateRuleText,
} from "./format";

/**
 * The Special Dates list as a printable US-letter PDF, made in the browser.
 *
 * Built the way the event flyer is: `specialDatesLayout` is pure and decides
 * every line as plain numbers, so whether it fits can be tested without a
 * canvas, and `downloadSpecialDatesPdf` replays it into jsPDF (loaded lazily,
 * so it stays out of the precached shell).
 *
 * It tries hard to fit on one page -- a sheet for the bulletin board or the
 * front desk -- by trying more columns and then smaller type, in that order,
 * down to a size that is still comfortable to read. A range too long for that
 * runs onto as many pages as it needs, at full size, rather than shrinking into
 * something nobody can read.
 */

export const MARGIN = 36;
const COLUMN_GAP = 18;

const ORG_SIZE = 13;
const TITLE_SIZE = 22;
const RANGE_SIZE = 11;
const CONTINUED_SIZE = 11;
const FOOTER_SIZE = 8;
/** Room kept under the body for "Page n of m" when there is more than one page. */
const FOOTER_SPACE = 20;
const HEADER_RULE = 1;
const HEADER_GAP = 14;

/** Body sizes at a scale of 1; each fitting attempt multiplies them. */
const HEADING_SIZE = 11;
const HEADING_LEADING = 15;
const DAY_GAP = 9;
/** A day heading directly under a week heading sits closer to it. */
const DAY_GAP_IN_WEEK = 4;
const WEEK_SIZE = 13;
const WEEK_LEADING = 18;
const WEEK_GAP = 16;
const WEEK_RULE = 1;
const ENTRY_SIZE = 10;
const ENTRY_LEADING = 13;
const ENTRY_GAP = 2;
/** How far a wrapped detail line is indented under the name. */
const HANGING_INDENT = 10;
const DAY_RULE = 0.5;
/** `--color-ink-muted`: the brand gold is too faint for small print on paper. */
const DETAIL_COLOR = "#6b6b6b";

/**
 * The ways of fitting on one page, tried in order: more columns before smaller
 * type, because a column costs nothing in legibility. The last one sets entries
 * at 7pt, about the smallest that reads comfortably on paper.
 */
export const FIT_ATTEMPTS: ReadonlyArray<{ columns: number; scale: number }> = [
  { columns: 1, scale: 1 },
  { columns: 2, scale: 1 },
  { columns: 2, scale: 0.9 },
  { columns: 3, scale: 0.9 },
  { columns: 3, scale: 0.8 },
  { columns: 3, scale: 0.7 },
];
/** What a range too long for one page is set in instead. */
export const PAGINATED = { columns: 2, scale: 1 } as const;

export type LineRole =
  | "org"
  | "title"
  | "range"
  | "continued"
  | "footer"
  | "week"
  | "heading"
  | "name"
  | "detail"
  | "empty";

export interface PdfLine extends FlyerText {
  color: string;
  role: LineRole;
  /** The body column a line sits in; absent for the header and footer. */
  column?: number;
}

export interface PdfPage {
  lines: PdfLine[];
  rules: Array<FlyerBox & { color: string }>;
}

export interface SpecialDatesLayout {
  pages: PdfPage[];
  columns: number;
  scale: number;
  /** True when it all fits on one page. */
  fits: boolean;
  /** The width of each body column, for checking nothing overflows. */
  columnWidth: number;
}

type Day = UpcomingDatesDto["days"][number];

/** "November 29, 2026": a printout outlives the week it is made in, so the year is always there. */
function formatRangeDate(iso: string): string {
  return parseIsoDate(iso).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatRange(start: string, end: string): string {
  return start === end
    ? formatRangeDate(start)
    : `${formatRangeDate(start)} – ${formatRangeDate(end)}`;
}

function entryName(entry: SpecialDateOccurrenceDto): string {
  return entry.relatedPersonName
    ? `${entry.personName} & ${entry.relatedPersonName}`
    : entry.personName;
}

/** "Birthday · Turning 41" / "Name Day · St. Anna · 2nd Sunday after Pascha". */
function entryDetail(entry: SpecialDateOccurrenceDto): string {
  return [specialDateLabel(entry.type), specialDateDetail(entry), specialDateRuleText(entry)]
    .filter(Boolean)
    .join(" · ");
}

/** A line laid out relative to its block: `dy` is the baseline below the block's top. */
interface BlockLine {
  text: string;
  dx: number;
  dy: number;
  size: number;
  bold: boolean;
  color: string;
  role: LineRole;
}

/** Something that is never split across columns: a day heading, or one entry. */
interface Block {
  lines: BlockLine[];
  height: number;
  /** The rule under a heading, relative to the block. */
  rule?: { dy: number; h: number; color: string };
  heading: boolean;
}

function headingBlock(day: Day, scale: number, gapBefore: number): Block {
  const size = HEADING_SIZE * scale;
  const gap = gapBefore * scale;
  const leading = HEADING_LEADING * scale;
  return {
    heading: true,
    lines: [
      {
        text: formatDayLabel(day.date),
        dx: 0,
        dy: gap + size,
        size,
        bold: true,
        color: COLOR.primary,
        role: "heading",
      },
    ],
    rule: { dy: gap + size + 3 * scale, h: DAY_RULE, color: COLOR.accent },
    height: gap + leading,
  };
}

/**
 * "December 27 – 31", or "November 29 – December 5" across a month end. The
 * year is left to the page header; a one-day week is just its day.
 */
export function formatWeekRange(start: string, end: string): string {
  const from = parseIsoDate(start);
  const to = parseIsoDate(end);
  const month = (date: Date) => date.toLocaleDateString(undefined, { month: "long" });
  if (start === end) return `${month(from)} ${from.getDate()}`;
  return from.getMonth() === to.getMonth()
    ? `${month(from)} ${from.getDate()} – ${to.getDate()}`
    : `${month(from)} ${from.getDate()} – ${month(to)} ${to.getDate()}`;
}

function weekBlock(
  start: string,
  end: string,
  width: number,
  scale: number,
  measure: TextMeasure,
  first: boolean
): Block {
  const size = WEEK_SIZE * scale;
  const leading = WEEK_LEADING * scale;
  const gap = first ? 0 : WEEK_GAP * scale;
  // Wrapped, not clipped: in a narrow column a long week can need two lines.
  const texts = measure.split(`Week of ${formatWeekRange(start, end)}`, width, size, true);
  const last = gap + size + (texts.length - 1) * leading;
  return {
    heading: true,
    lines: texts.map((text, index) => ({
      text,
      dx: 0,
      dy: gap + size + index * leading,
      size,
      bold: true,
      color: COLOR.ink,
      role: "week" as const,
    })),
    rule: { dy: last + 4 * scale, h: WEEK_RULE, color: COLOR.primary },
    height: gap + texts.length * leading,
  };
}

function emptyWeekBlock(scale: number): Block {
  const size = ENTRY_SIZE * scale;
  return {
    heading: false,
    lines: [
      {
        text: "Nothing this week.",
        dx: 0,
        dy: DAY_GAP_IN_WEEK * scale + size,
        size,
        bold: false,
        color: DETAIL_COLOR,
        role: "empty",
      },
    ],
    height: (DAY_GAP_IN_WEEK + ENTRY_LEADING + ENTRY_GAP) * scale,
  };
}

function entryBlock(
  entry: SpecialDateOccurrenceDto,
  width: number,
  scale: number,
  measure: TextMeasure
): Block {
  const size = ENTRY_SIZE * scale;
  const leading = ENTRY_LEADING * scale;
  const name = entryName(entry);
  const detail = entryDetail(entry);
  const lines: BlockLine[] = [];
  const at = (index: number) => size + index * leading;

  const nameLines = measure.split(name, width, size, true);
  const separator = "  ";
  const nameWidth = measure.width(name, size, true);
  const combined =
    nameLines.length === 1 && nameWidth + measure.width(separator + detail, size) <= width;

  nameLines.forEach((text, index) => {
    lines.push({ text, dx: 0, dy: at(index), size, bold: true, color: COLOR.ink, role: "name" });
  });
  if (combined) {
    lines.push({
      text: detail,
      dx: nameWidth + measure.width(separator, size),
      dy: at(0),
      size,
      bold: false,
      color: DETAIL_COLOR,
      role: "detail",
    });
  } else {
    measure.split(detail, width - HANGING_INDENT * scale, size).forEach((text, index) => {
      lines.push({
        text,
        dx: HANGING_INDENT * scale,
        dy: at(nameLines.length + index),
        size,
        bold: false,
        color: DETAIL_COLOR,
        role: "detail",
      });
    });
  }

  const count = new Set(lines.map((line) => line.dy)).size;
  return { heading: false, lines, height: count * leading + ENTRY_GAP * scale };
}

function dayBlocks(
  days: Day[],
  width: number,
  scale: number,
  measure: TextMeasure,
  firstGap: number
): Block[] {
  const blocks: Block[] = [];
  days
    .filter((day) => day.dates.length > 0)
    .forEach((day, index) => {
      blocks.push(headingBlock(day, scale, index === 0 ? firstGap : DAY_GAP));
      for (const entry of day.dates) blocks.push(entryBlock(entry, width, scale, measure));
    });
  return blocks;
}

function blocksFor(
  data: UpcomingDatesDto,
  width: number,
  scale: number,
  measure: TextMeasure,
  byWeek: boolean
): Block[] {
  if (!byWeek) return dayBlocks(data.days, width, scale, measure, 0);

  /*
   * Sunday-to-Saturday weeks, every one of them shown -- an empty week says so
   * rather than vanishing, since a gap in a week-by-week sheet reads as a
   * mistake. The first and last weeks are cut at the range's ends, so no
   * heading promises days that were not fetched.
   */
  const blocks: Block[] = [];
  for (let start = data.start, first = true; start <= data.end; first = false) {
    const saturday = addDaysIso(start, 6 - parseIsoDate(start).getDay());
    const end = saturday < data.end ? saturday : data.end;
    const days = data.days.filter((day) => day.date >= start && day.date <= end);
    blocks.push(weekBlock(start, end, width, scale, measure, first));
    const inWeek = dayBlocks(days, width, scale, measure, DAY_GAP_IN_WEEK);
    blocks.push(...(inWeek.length > 0 ? inWeek : [emptyWeekBlock(scale)]));
    start = addDaysIso(saturday, 1);
  }
  return blocks;
}

function header(
  organizationName: string,
  range: string,
  measure: TextMeasure
): { page: PdfPage; bottom: number } {
  const lines: PdfLine[] = [];
  const width = PAGE.width - 2 * MARGIN;
  let y = MARGIN;
  if (organizationName.trim()) {
    for (const text of measure.split(organizationName.trim(), width, ORG_SIZE, true)) {
      y += ORG_SIZE;
      lines.push({
        text,
        x: MARGIN,
        y,
        size: ORG_SIZE,
        bold: true,
        align: "left",
        color: COLOR.primary,
        role: "org",
      });
      y += 4;
    }
    y += 4;
  }
  y += TITLE_SIZE;
  lines.push({
    text: "Special Dates",
    x: MARGIN,
    y,
    size: TITLE_SIZE,
    bold: true,
    align: "left",
    color: COLOR.ink,
    role: "title",
  });
  y += 6 + RANGE_SIZE;
  lines.push({
    text: range,
    x: MARGIN,
    y,
    size: RANGE_SIZE,
    bold: false,
    align: "left",
    color: COLOR.ink,
    role: "range",
  });
  y += 8;
  const rules = [{ x: MARGIN, y, w: width, h: HEADER_RULE, color: COLOR.primary }];
  return { page: { lines, rules }, bottom: y + HEADER_RULE + HEADER_GAP };
}

function continuedHeader(range: string): { page: PdfPage; bottom: number } {
  const y = MARGIN + CONTINUED_SIZE;
  return {
    page: {
      lines: [
        {
          text: `Special Dates · ${range}`,
          x: MARGIN,
          y,
          size: CONTINUED_SIZE,
          bold: true,
          align: "left",
          color: COLOR.ink,
          role: "continued",
        },
      ],
      rules: [
        { x: MARGIN, y: y + 6, w: PAGE.width - 2 * MARGIN, h: DAY_RULE, color: COLOR.primary },
      ],
    },
    bottom: y + 6 + HEADER_GAP,
  };
}

/**
 * Flows blocks down columns and onto pages. A heading is moved on with its
 * first entry rather than left alone at the foot of a column.
 */
function flow(
  blocks: Block[],
  columns: number,
  columnWidth: number,
  first: { page: PdfPage; bottom: number },
  next: () => { page: PdfPage; bottom: number },
  bottom: number
): PdfPage[] {
  const pages: PdfPage[] = [first.page];
  let top = first.bottom;
  let column = 0;
  let y = top;

  const advance = () => {
    column++;
    if (column >= columns) {
      const fresh = next();
      pages.push(fresh.page);
      top = fresh.bottom;
      column = 0;
    }
    y = top;
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    // A heading needs room for itself and everything down to the first entry
    // under it -- a week heading, its first day's heading, and that entry.
    let needed = 0;
    for (let k = i; k < blocks.length; k++) {
      needed += blocks[k]!.height;
      if (!blocks[k]!.heading) break;
    }
    const atTop = y === top;
    if (!atTop && y + needed > bottom) advance();

    // Starting a column, the gap above a heading is wasted space.
    const shift =
      y === top && block.heading && block.lines[0] ? block.lines[0].dy - block.lines[0].size : 0;
    const page = pages.at(-1)!;
    const x = MARGIN + column * (columnWidth + COLUMN_GAP);
    for (const line of block.lines) {
      page.lines.push({
        text: line.text,
        x: x + line.dx,
        y: y + line.dy - shift,
        size: line.size,
        bold: line.bold,
        align: "left",
        color: line.color,
        role: line.role,
        column,
      });
    }
    if (block.rule) {
      page.rules.push({
        x,
        y: y + block.rule.dy - shift,
        w: columnWidth,
        h: block.rule.h,
        color: block.rule.color,
      });
    }
    y += block.height - shift;
  }
  return pages;
}

function attempt(
  data: UpcomingDatesDto,
  organizationName: string,
  measure: TextMeasure,
  columns: number,
  scale: number,
  paginate: boolean,
  byWeek: boolean
): SpecialDatesLayout {
  const range = formatRange(data.start, data.end);
  const columnWidth = (PAGE.width - 2 * MARGIN - (columns - 1) * COLUMN_GAP) / columns;
  const first = header(organizationName, range, measure);
  const blocks = blocksFor(data, columnWidth, scale, measure, byWeek);

  if (blocks.length === 0) {
    const size = ENTRY_SIZE * scale;
    first.page.lines.push({
      text: "Nothing in this range.",
      x: MARGIN,
      y: first.bottom + size,
      size,
      bold: false,
      align: "left",
      color: COLOR.ink,
      role: "empty",
    });
    return { pages: [first.page], columns, scale, fits: true, columnWidth };
  }

  const bottom = PAGE.height - MARGIN - (paginate ? FOOTER_SPACE : 0);
  const pages = flow(blocks, columns, columnWidth, first, () => continuedHeader(range), bottom);

  if (pages.length > 1) {
    pages.forEach((page, index) => {
      page.lines.push({
        text: `Page ${index + 1} of ${pages.length}`,
        x: PAGE.width / 2,
        y: PAGE.height - MARGIN,
        size: FOOTER_SIZE,
        bold: false,
        align: "center",
        color: COLOR.ink,
        role: "footer",
      });
    });
  }
  return { pages, columns, scale, fits: pages.length === 1, columnWidth };
}

/**
 * The first of `FIT_ATTEMPTS` that puts everything on one page, or, when none
 * does, the range over several pages at `PAGINATED`.
 */
export interface SpecialDatesPdfOptions {
  /** Group the days under Sunday-to-Saturday week headings. */
  byWeek?: boolean;
}

export function specialDatesLayout(
  data: UpcomingDatesDto,
  organizationName: string,
  measure: TextMeasure,
  { byWeek = false }: SpecialDatesPdfOptions = {}
): SpecialDatesLayout {
  for (const { columns, scale } of FIT_ATTEMPTS) {
    const layout = attempt(data, organizationName, measure, columns, scale, false, byWeek);
    if (layout.fits) return layout;
  }
  return attempt(data, organizationName, measure, PAGINATED.columns, PAGINATED.scale, true, byWeek);
}

/** Builds the PDF and offers it as `special-dates-<start>-to-<end>.pdf`. */
export async function downloadSpecialDatesPdf(
  data: UpcomingDatesDto,
  organizationName: string,
  options: SpecialDatesPdfOptions = {}
): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const { measure, draw } = pdfText(doc);
  const layout = specialDatesLayout(data, organizationName, measure, options);

  layout.pages.forEach((page, index) => {
    if (index > 0) doc.addPage();
    for (const rule of page.rules) {
      doc.setFillColor(...rgb(rule.color));
      doc.rect(rule.x, rule.y, rule.w, rule.h, "F");
    }
    for (const line of page.lines) draw(line, line.color);
  });

  downloadBlob(doc.output("blob"), `special-dates-${data.start}-to-${data.end}.pdf`);
}
