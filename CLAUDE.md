# Notes for Claude

## Finishing a change
When done with code updates, always:
1. Show screenshots of the change working (Playwright against `npm run dev -w app`, mocking `/api/*` if no local API is running).
2. Commit, push, and open a pull request.

## Pull requests from app feedback
When a session starts from a feedback thread, its message has a `Thread: https://…` line.
Start the pull request description with `Feedback: <that URL>`. The link is fine to publish,
since opening it needs a sign-in; the thread's text and people's names are not.
