import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import type { SpecialDateOccurrenceDto, UpcomingDatesDto } from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { DayInView } from "../components/DayInView";
import { MonthCalendar } from "../components/MonthCalendar";
import { SpecialDateList } from "../components/SpecialDateList";
import { PrintSpecialDatesModal } from "../components/PrintSpecialDatesModal";
import { CalendarIcon, ListIcon, PrintIcon } from "../components/navIcons";
import { ICON } from "../components/PhoneHeading";
import {
  Button,
  ErrorNotice,
  PageHeading,
  Spinner,
  useMinWidth,
  inputClass,
} from "../components/ui";
import { formatDayLabel, formatMonthDay, parseIsoDate, todayIso } from "../lib/format";

/**
 * "Upcoming special dates."
 *
 * Defaults to today and the next six days, with the range adjustable. The month
 * grid is the optional second view; the list is the default on a phone, where a
 * calendar is cramped.
 *
 * Everything about what you are looking at -- the view, the range, the month,
 * the day -- lives in the query string rather than in component state, for the
 * same reasons Directory's search and filter do. It travels in a link, survives
 * a reload, and above all it comes back when you do: tapping a name here
 * unmounts this page, and held in `useState` the calendar would reset to the
 * current month and today the moment you pressed the back chevron. Which of the
 * writes below pushes a history entry and which replaces one is the whole
 * subtlety, and is commented at each.
 */

const RANGE_PRESETS = [7, 14, 30] as const;
const MAX_DAYS = 366;
const DEFAULT_DAYS = 7;

type View = "list" | "calendar";

interface CalendarResponse {
  year: number;
  month: number;
  days: { date: string; dates: SpecialDateOccurrenceDto[] }[];
}

/** `YYYY-MM`, the form the `month` param takes. */
function monthParam(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/*
 * Everything below parses defensively and falls back to the default rather than
 * trusting what it finds. These are four values that used to be `useState` with
 * a type each; in the URL they are strings someone can edit in the address bar,
 * and `days=-4` or `month=banana` has to mean "the default" and not a request
 * for four hundred days or an invalid Date.
 */

function readView(params: URLSearchParams): View {
  return params.get("view") === "calendar" ? "calendar" : "list";
}

function readDays(params: URLSearchParams): number {
  const raw = params.get("days");
  if (!raw) return DEFAULT_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_DAYS;
  return Math.min(Math.max(parsed, 1), MAX_DAYS);
}

function readMonth(params: URLSearchParams): { year: number; month: number } {
  const now = new Date();
  const thisMonth = { year: now.getFullYear(), month: now.getMonth() + 1 };

  const match = /^(\d{4})-(\d{2})$/.exec(params.get("month") ?? "");
  if (!match) return thisMonth;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return thisMonth;
  return { year, month };
}

/**
 * With no `day` param, today -- but only when today is a day the grid on screen
 * actually shows. Without that second half, paging to next month and reloading
 * selects a date that is not in the month you are looking at, and the list
 * underneath describes a day you cannot see.
 */
function readSelectedDate(params: URLSearchParams, year: number, month: number): string | null {
  const explicit = params.get("day");
  if (explicit) return explicit;

  const today = todayIso();
  return today.startsWith(monthParam(year, month)) ? today : null;
}

export function UpcomingDates() {
  const { me, organizationId } = useMe();
  const [params, setParams] = useSearchParams();
  const [printing, setPrinting] = useState(false);
  const wide = useMinWidth("(min-width: 48rem)");

  const view = readView(params);
  const days = readDays(params);
  const { year: calendarYear, month: calendarMonth } = readMonth(params);
  const selectedDate = readSelectedDate(params, calendarYear, calendarMonth);

  // The browser's today, so the window is the user's day rather than the
  // server's timezone.
  const start = todayIso();

  /*
   * A push, not a replace: one deliberate press of a two-position switch is
   * exactly the kind of thing the browser's back button should undo.
   */
  function chooseView(next: View): void {
    setParams((prev) => {
      const updated = new URLSearchParams(prev);
      if (next === "calendar") updated.set("view", "calendar");
      else updated.delete("view");
      return updated;
    });
  }

  /*
   * Merged into whatever is already there, and the default dropped rather than
   * spelled out, so the common case leaves no query string at all.
   *
   * `replace` for the number box and a push for the presets, which is the same
   * split Directory draws between typing and clicking: three buttons are three
   * decisions worth being able to undo, where the box would otherwise leave a
   * history entry per digit.
   */
  function writeDays(next: number, options?: { replace?: boolean }): void {
    const clamped = Math.min(Math.max(next, 1), MAX_DAYS);
    setParams((prev) => {
      const updated = new URLSearchParams(prev);
      if (clamped === DEFAULT_DAYS) updated.delete("days");
      else updated.set("days", String(clamped));
      return updated;
    }, options);
  }

  /*
   * Year and month are one param rather than two, so there is no window in
   * which they disagree -- two writes, or one of the two missing from a
   * hand-edited URL, used to be expressible as "March 2026" and "September" at
   * the same time.
   *
   * A replace, unlike the view and range switches: paging through months is a
   * thing people do several times in a row, and pushing each one would bury the
   * page you arrived from under a stack of months for the chevron to walk back
   * through. The month is still in the URL, so coming back still finds it.
   */
  function changeMonth(year: number, month: number): void {
    setParams(
      (prev) => {
        const updated = new URLSearchParams(prev);
        updated.set("month", monthParam(year, month));
        // The selected day belongs to the month being left behind.
        updated.delete("day");
        return updated;
      },
      { replace: true }
    );
  }

  // Also a replace, and for the same reason: tapping around a grid to see what
  // is on each day is browsing, not navigating.
  function selectDate(date: string): void {
    setParams(
      (prev) => {
        const updated = new URLSearchParams(prev);
        updated.set("day", date);
        return updated;
      },
      { replace: true }
    );
  }

  /*
   * Each view fetches only while it is the one on screen, but what it fetched
   * stays in the cache -- so the list/calendar toggle no longer costs a request
   * every time it is pressed.
   */
  const upcomingQuery = useQuery({
    queryKey: qk.upcomingDates(organizationId, start, days),
    queryFn: ({ signal }) =>
      api<UpcomingDatesDto>("/special-dates/upcoming", { signal, query: { start, days } }),
    enabled: view === "list",
  });

  const calendarQuery = useQuery({
    queryKey: qk.calendar(organizationId, calendarYear, calendarMonth),
    queryFn: ({ signal }) =>
      api<CalendarResponse>("/special-dates/calendar", {
        signal,
        query: { year: calendarYear, month: calendarMonth },
      }),
    enabled: view === "calendar",
  });

  const upcoming = upcomingQuery.data ?? null;
  const calendar = calendarQuery.data ?? null;
  const loading = view === "list" && upcomingQuery.isPending;
  const error =
    (view === "list" ? upcomingQuery.error?.message : calendarQuery.error?.message) ?? null;

  const canPrint = Boolean(upcoming) && !loading;
  // No weekdays, so that it fits beside the bell on a phone.
  const shortRange =
    view === "list" && upcoming
      ? `${formatIsoMonthDay(upcoming.start)} to ${formatIsoMonthDay(upcoming.end)}`
      : undefined;

  const selectedDay = calendar?.days.find((day) => day.date === selectedDate);

  return (
    <>
      <PageHeading
        title="Special Dates"
        subtitle={
          view === "list" && upcoming
            ? `${formatDayLabel(upcoming.start)} to ${formatDayLabel(upcoming.end)}`
            : undefined
        }
        actions={
          <>
            {view === "list" && (
              <Button
                variant="secondary"
                onClick={() => setPrinting(true)}
                disabled={!canPrint}
                className="mr-auto"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5 fill-current">
                  <path d="M6 2h8a1 1 0 0 1 1 1v3h1a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2v2a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-2H3a1 1 0 0 1-1-1V8a2 2 0 0 1 2-2h1V3a1 1 0 0 1 1-1Zm.6 1.6v2.4h6.8V3.6H6.6Zm0 9v3.8h6.8v-3.8H6.6ZM4 7.6a.4.4 0 0 0-.4.4v5.4H5V12a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v1.4h1.4V8a.4.4 0 0 0-.4-.4H4Zm10.2 1a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Z" />
                </svg>
                Print
              </Button>
            )}
            <ViewSwitch view={view} onChange={chooseView} />
          </>
        }
        phone={{
          subtitle: shortRange,
          controls: (
            <>
              <ViewSwitch view={view} onChange={chooseView} fill />
              {view === "list" && (
                <Button
                  variant="secondary"
                  className="px-3.5"
                  onClick={() => setPrinting(true)}
                  disabled={!canPrint}
                >
                  <PrintIcon />
                  Print
                </Button>
              )}
            </>
          ),
          filters: view === "list" && <RangePicker days={days} onChange={writeDays} />,
          collapsedSubtitle: view === "list" && (
            <DayInView days={upcoming} label={dayWithoutYear} fallback={shortRange} />
          ),
          collapsedActions: [
            view === "list"
              ? {
                  label: "Show calendar",
                  icon: <CalendarIcon className={ICON} />,
                  tone: "plain",
                  onSelect: () => chooseView("calendar"),
                }
              : {
                  label: "Show list",
                  icon: <ListIcon className={ICON} />,
                  tone: "plain",
                  onSelect: () => chooseView("list"),
                },
            ...(view === "list"
              ? [
                  {
                    label: "Print",
                    icon: <PrintIcon className={ICON} />,
                    tone: "clear" as const,
                    onSelect: () => setPrinting(true),
                    disabled: !canPrint,
                  },
                ]
              : []),
          ],
        }}
      />

      {error && <ErrorNotice message={error} />}
      {printing && upcoming && (
        <PrintSpecialDatesModal
          organizationId={organizationId}
          organizationName={me?.organization?.name ?? ""}
          initialStart={upcoming.start}
          initialEnd={upcoming.end}
          onClose={() => setPrinting(false)}
        />
      )}

      {view === "list" ? (
        <>
          {/* On a phone this is in the heading. */}
          {wide && (
            <div className="mb-6">
              <RangePicker days={days} onChange={writeDays} />
            </div>
          )}

          {loading ? (
            <Spinner label="Loading dates" />
          ) : (
            <SpecialDateList days={upcoming?.days ?? []} />
          )}
        </>
      ) : (
        <div className="space-y-6">
          <MonthCalendar
            year={calendarYear}
            month={calendarMonth}
            days={calendar?.days ?? []}
            selectedDate={selectedDate}
            onSelectDate={selectDate}
            onChangeMonth={changeMonth}
          />

          {selectedDate && (
            <SpecialDateList
              days={selectedDay ? [selectedDay] : [{ date: selectedDate, dates: [] }]}
              emptyTitle="Nothing on this day"
            />
          )}
        </div>
      )}
    </>
  );
}

/** The list's own heading for a day, less the year, which the small title has no room for. */
function dayWithoutYear(iso: string): string {
  return parseIsoDate(iso).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

/** "December 23", for an ISO day whose year goes without saying. */
function formatIsoMonthDay(iso: string): string {
  const date = parseIsoDate(iso);
  return formatMonthDay(date.getMonth() + 1, date.getDate());
}

function ViewSwitch({
  view,
  onChange,
  fill = false,
}: {
  view: View;
  onChange: (next: View) => void;
  /** Takes the rest of its row, half to each side: the phone's. */
  fill?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="View"
      className={`overflow-hidden rounded-md border border-primary ${
        fill ? "flex h-11 flex-1" : "inline-flex"
      }`}
    >
      {(["list", "calendar"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={view === option}
          onClick={() => onChange(option)}
          className={`font-bold capitalize transition ${
            fill ? "flex-1 px-2" : "tap-target px-4 py-2"
          } ${view === option ? "bg-primary text-white" : "text-primary hover:bg-primary/10"}`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

function RangePicker({
  days,
  onChange,
}: {
  days: number;
  onChange: (next: number, options?: { replace?: boolean }) => void;
}) {
  return (
    <div className="flex items-center gap-2 md:flex-wrap md:items-end md:gap-3">
      <div
        role="group"
        aria-label="Range"
        className="flex min-w-0 flex-1 overflow-hidden rounded-md border border-line md:inline-flex md:flex-none"
      >
        {RANGE_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={days === preset}
            onClick={() => onChange(preset)}
            className={`tap-target px-3 py-2 font-bold transition max-md:min-h-[2.625rem] max-md:flex-1 max-md:whitespace-nowrap max-md:px-0 max-md:text-[0.9375rem] max-[22rem]:text-[0.8125rem] ${
              days === preset ? "bg-primary/10 text-primary" : "text-ink-muted hover:text-primary"
            }`}
          >
            {preset} days
          </button>
        ))}
      </div>

      <label className="flex items-center gap-2 text-sm text-ink-muted">
        <span className="md:font-bold">or</span>
        <input
          className={`${inputClass} w-24 max-md:h-11 max-md:w-12 max-md:px-2`}
          type="number"
          min={1}
          max={MAX_DAYS}
          aria-label="Number of days"
          value={days}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(next, { replace: true });
          }}
        />
        <span>days</span>
      </label>
    </div>
  );
}
