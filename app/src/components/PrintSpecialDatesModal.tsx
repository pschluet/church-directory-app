import { type FormEvent, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { UpcomingDatesDto } from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { daysInRangeIso } from "../lib/format";
import { downloadSpecialDatesPdf } from "../lib/specialDatesPdf";
import { Button, Field, Modal, inputClass } from "./ui";

/** The most the API will return in one go, and so the longest printable range. */
export const MAX_PRINT_DAYS = 366;

/**
 * "Print special dates": choose a range, get a PDF.
 *
 * Opens on the range the list is showing, but the printout is its own range --
 * a month for the bulletin, say -- so changing it here leaves the page alone.
 * The dates are fetched through the query cache, which makes printing what is
 * already on screen free.
 *
 * Anything longer than a week is grouped into Sunday-to-Saturday weeks, which
 * is how a parish plans; a week or less is short enough to read as one list.
 */
export function PrintSpecialDatesModal({
  organizationId,
  organizationName,
  initialStart,
  initialEnd,
  onClose,
}: {
  organizationId: string | null;
  organizationName: string;
  initialStart: string;
  initialEnd: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const days = start && end ? daysInRangeIso(start, end) : 0;
  const rangeError =
    !start || !end
      ? "Choose a start and an end date."
      : days < 1
        ? "The end date must be on or after the start date."
        : days > MAX_PRINT_DAYS
          ? `Choose a range of at most ${MAX_PRINT_DAYS} days.`
          : null;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (rangeError) return;
    setBusy(true);
    setError(null);
    try {
      const data = await queryClient.fetchQuery({
        queryKey: qk.upcomingDates(organizationId, start, days),
        queryFn: ({ signal }) =>
          api<UpcomingDatesDto>("/special-dates/upcoming", { signal, query: { start, days } }),
      });
      await downloadSpecialDatesPdf(data, organizationName, { byWeek: days > 7 });
      onClose();
    } catch {
      setError("Could not make the PDF. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Print special dates" onClose={onClose}>
      <form className="space-y-4" onSubmit={(event) => void submit(event)} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="From">
            <input
              className={inputClass}
              type="date"
              value={start}
              onChange={(event) => setStart(event.target.value)}
              required
            />
          </Field>
          <Field label="To">
            <input
              className={inputClass}
              type="date"
              value={end}
              min={start || undefined}
              onChange={(event) => setEnd(event.target.value)}
              required
            />
          </Field>
        </div>

        <p className="text-sm text-ink-muted" aria-live="polite">
          {rangeError ??
            (days > 7
              ? `${days} days, grouped by week (Sunday to Saturday).`
              : `${days} ${days === 1 ? "day" : "days"}.`)}
        </p>

        {error && (
          <p role="alert" className="text-sm font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || rangeError !== null}>
            {busy ? "Making PDF…" : "Download PDF"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
