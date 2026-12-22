/**
 * The frosted glass behind a control: put it first inside a positioned element
 * with its own stacking context, and it fills it, corners included.
 *
 * An element of its own rather than a `backdrop-filter` on the control, because
 * a blur has nothing to sample past the edge of the box it is on and fades back
 * to the sharp page there -- on a bar this thin, that left the names scrolling
 * under it readable. The pane blurs a larger box and clips it (see `.glass-pane`
 * in theme.css). It also leaves the control free to overflow, as the bell's
 * badge does.
 */
export function GlassPane({
  className = "",
  sheen = false,
}: {
  className?: string;
  /** A band of light that crosses the glass as a `.glass-pop` opens. */
  sheen?: boolean;
}) {
  return (
    <span aria-hidden="true" className={`glass-pane ${className}`}>
      {sheen && <span className="glass-sheen" />}
    </span>
  );
}
