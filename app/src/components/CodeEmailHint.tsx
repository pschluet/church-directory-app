/**
 * Where to look when a 6-digit code does not turn up. Said on the screen that
 * is waiting for the code rather than in the email itself: a note inside a
 * message already sitting in spam is read too late to help. Marking it "not
 * spam" is what teaches a mail provider that the next one is wanted.
 */
export function CodeEmailHint() {
  return (
    <p className="mt-2 text-sm text-ink-muted">
      Don’t see it? Check your spam folder, and mark it “not spam” so the next one reaches your
      inbox.
    </p>
  );
}
