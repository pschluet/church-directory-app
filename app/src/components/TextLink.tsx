import type { ReactNode } from "react";
import { inAppPath } from "../lib/appLinks";
import { Link } from "./nav";

/**
 * A link somebody typed. One of the app's own pages opens in place, like any
 * other link in the app; anywhere else opens in a new tab.
 */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  const path = inAppPath(href);
  if (path) {
    return (
      <Link to={path} className="text-accent underline">
        {children}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
      {children}
    </a>
  );
}
