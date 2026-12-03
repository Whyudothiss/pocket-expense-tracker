# Architecture

Pocket uses a React/TypeScript frontend, a Cloudflare Worker and D1. It receives events from user-controlled automations; it does not sign in to banks or read other iPhone apps' notifications.

## Authentication and isolation

The browser uses invite-only WebAuthn passkeys with required user verification, origin/RP validation and five-minute one-use challenges. Invitations last 24 hours and are consumed atomically during enrollment. Authentication attempts are rate-limited per IP.

Sessions use HttpOnly, SameSite=Strict cookies, Secure on HTTPS, with a fixed 12-hour server expiry and a 30-minute inactivity limit. Every private request checks both deadlines on the server. Only the same-origin, cookie-authenticated `POST /api/session/activity` endpoint renews inactivity; it never extends the 12-hour maximum or revives an expired session. Browser pointer, keyboard and scroll interactions trigger activity updates, coalesced to at most one every 15 seconds with a trailing update while visible. Automatic polling, intake events, session checks and simply showing the app do not renew inactivity.

The frontend restores a valid cookie session after a refresh or reopening, without another passkey prompt. It refreshes data every 15 seconds while visible and rechecks on return from the background or browser page restoration. At the known deadline it clears the private view while checking the server, allowing activity from another tab to be respected. Expiry or any private API's HTTP 401 clears private state and returns to passkey sign-in. One-time intake secrets are cleared when hidden. Pending responses cannot restore private state after logout or leaving the tracker. Explicit logout revokes the server session and clears the cookie; a network failure is shown so logout can be retried.

Private API queries enforce owner filters. Background credentials are separate, revocable and scoped to one owner and source; they cannot read or edit expenses.

## Ingestion

`POST /api/ingest` validates an authenticated source envelope with a stable external event ID. Apple Pay intake requires a configured card alias, explicit ISO currency, a decimal amount string, merchant and timestamp. The Gmail adapter runs inside the mailbox owner's Apps Script project and verifies exact configured sender addresses and Gmail-aligned DMARC results before submitting relevant labelled messages.

Acknowledged events, candidate transactions and token health update atomically. Exact retries return the original acknowledgement. Reusing an event ID with a changed payload returns HTTP 409. A short owner-level lease serializes ingestion; busy requests return HTTP 503 with Retry-After for automatic retries. A crashed lease expires after one minute.

The adapter schedules a poll every minute and searches from its last completed scan with a 15-minute overlap, bounded to 30 days and 1,000 threads. Failed or incomplete scans retain the checkpoint. Message-level IDs avoid treating an entire email thread as delivered. Runtime and scheduling quotas still apply.

## Evidence and editable records

Original redacted evidence and normalized source records are immutable. Edits are stored separately as overrides. Security messages retain no subject or body. General request logging is disabled in the configuration template.

Explicit email recovery adds an immutable `event_reprocessings` audit link and a transaction; the original review event is retained unchanged. The `event_results` view resolves recovered outcomes for intake retries, health, debugging and coverage eligibility. Recovery never creates coverage evidence. A single insert and its validation trigger make the selected batch atomic; existing transaction overlaps abort it. The operator CLI defaults to preview and requires explicit event IDs plus `--apply` to write. Apply migration `0003_email_reprocessing.sql` before deploying code that reads this view.

Duplicate matching projects original source records into expenses; new intake always retains one immutable transaction per distinct event. Clear Apple Pay/bank-email pairs count once when both have the same mapped instrument, amount, currency, direction, flow, normalized merchant and payment time at the precision actually supplied. Minute-only bank timestamps match Wallet seconds within that same minute; precise timestamps must match to the second. Receipt time is never treated as payment time. Only mutually unique candidates combine automatically; same-source purchases remain separate, and event-ID retries remain idempotent. Existing records recover missing precision from their redacted source evidence without rewriting originals.

Matching uses original values even after edits. The earlier source record supplies the expense's editable details; automatic matching leaves a later edited record visible for explicit review. Matching checks the latest 5,000 source records, including already captured duplicates. Intake persists clear pairs in the same atomic batch as the source event; previously clear pairs are retained before considering a later arrival, so another same-source purchase cannot undo an established match. Existing clear pairs also appear combined on reads without changing original data. Automatic and explicit combine/separate decisions persist in `duplicate_decisions`; a manual combination retains the selected transaction's details and both originals. The UI can split a combination and restore matching after a keep-separate decision. Ambiguous records continue to count separately unless excluded, and both show actionable candidate links. Pre-upgrade events already attached to one transaction remain one expense.

Apply migration `0005_duplicate_decisions.sql` before deploying duplicate review controls. This adds only a decision table, validation trigger and index; it does not replace the production database, users or passkeys.

## Coverage and money

Coverage evidence requires an owned parsed event, a mapped instrument and explicit attestation of a real phone or redacted-email test. A successful request or synthetic fixture never automatically verifies a route. Verification applies only to the tested route and instrument.

SGD and Asia/Singapore are defaults. Integer minor units avoid floating-point accounting errors. Original foreign currency is preserved outside SGD totals until an actual conversion exists. Transfers do not count as spending; outgoing PayNow/PayLah payments default to expenses and can be corrected to transfers.

## Deployment boundary

Static assets are served by Workers, with `/api/*` routed through the Worker. Asset headers provide CSP and other security headers independently of Worker responses. D1 migrations establish foreign keys and immutable-evidence triggers. Production origin and database identity are supplied by a local, untracked Wrangler configuration based on the repository template.

Apply `0002_session_activity.sql` to the existing database before deploying the session-timeout code. It adds session activity tracking without changing users, passkeys or the original expiry. Legacy sessions use their original sign-in time because prior activity was not recorded, so they may require one fresh sign-in. This migration does not reprovision accounts or replace the database.

The public shell and fictional sample preview contain no real financial data. Production credentials, databases, device screenshots and personal operating notes do not belong in Git. No deployment, account creation or data migration runs merely by cloning the repository.

## Current limits

The UI loads the latest 5,000 transactions and 100 intake summaries. Intake health shows last-event timestamps, not a polling heartbeat. Unknown email formats require parser maintenance. Existing acknowledged review events are not automatically reprocessed by a parser update. An operator can preview selected bank-email review events with `npm run reprocess:email -- --remote EVENT_ID...`; after approval, the same command with `--apply` records audited recovery. Already recovered IDs are skipped. Free tiers and upstream delivery do not guarantee continuous capture.
