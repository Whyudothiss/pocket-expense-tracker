# Architecture

Pocket uses a React/TypeScript frontend, a Cloudflare Worker and D1. It receives events from user-controlled automations; it does not sign in to banks or read other iPhone apps' notifications.

## Authentication and isolation

The browser uses invite-only WebAuthn passkeys with required user verification, origin/RP validation and five-minute one-use challenges. Invitations last 24 hours and are consumed atomically during enrollment. Authentication attempts are rate-limited per IP.

Sessions use HttpOnly, SameSite=Strict cookies, Secure on HTTPS, with a 12-hour server expiry. The frontend clears private state and requests verification when hidden or reloaded. Private API queries enforce owner filters. Background credentials are separate, revocable and scoped to one owner and source; they cannot read or edit expenses.

## Ingestion

`POST /api/ingest` validates an authenticated source envelope with a stable external event ID. Apple Pay intake requires a configured card alias, explicit ISO currency, a decimal amount string, merchant and timestamp. The Gmail adapter runs inside the mailbox owner's Apps Script project and verifies exact configured sender addresses and Gmail-aligned DMARC results before submitting relevant labelled messages.

Acknowledged events, candidate transactions and token health update atomically. Exact retries return the original acknowledgement. Reusing an event ID with a changed payload returns HTTP 409. A short owner-level lease serializes ingestion; busy requests return HTTP 503 with Retry-After for automatic retries. A crashed lease expires after one minute.

The adapter schedules a poll every minute and searches from its last completed scan with a 15-minute overlap, bounded to 30 days and 1,000 threads. Failed or incomplete scans retain the checkpoint. Message-level IDs avoid treating an entire email thread as delivered. Runtime and scheduling quotas still apply.

## Evidence and editable records

Original redacted evidence and normalized source records are immutable. Edits are stored separately as overrides. Security messages retain no subject or body. General request logging is disabled in the configuration template.

Cross-source deduplication requires the same mapped instrument, amount, currency, merchant and identical explicit payment timestamp, with a unique unpaired candidate. Matching uses original records even after edits. Receipt time is not fabricated into payment time. Uncertain matches stay visible as possible duplicates.

## Coverage and money

Coverage evidence requires an owned parsed event, a mapped instrument and explicit attestation of a real phone or redacted-email test. A successful request or synthetic fixture never automatically verifies a route. Verification applies only to the tested route and instrument.

SGD and Asia/Singapore are defaults. Integer minor units avoid floating-point accounting errors. Original foreign currency is preserved outside SGD totals until an actual conversion exists. Transfers do not count as spending; outgoing PayNow/PayLah payments default to expenses and can be corrected to transfers.

## Deployment boundary

Static assets are served by Workers, with `/api/*` routed through the Worker. Asset headers provide CSP and other security headers independently of Worker responses. D1 migrations establish foreign keys and immutable-evidence triggers. Production origin and database identity are supplied by a local, untracked Wrangler configuration based on the repository template.

The public shell and fictional sample preview contain no real financial data. Production credentials, databases, device screenshots and personal operating notes do not belong in Git. No deployment, account creation or data migration runs merely by cloning the repository.

## Current limits

The UI loads the latest 5,000 transactions and 100 intake summaries. Intake health shows last-event timestamps, not a polling heartbeat. Unknown email formats require parser maintenance. Existing acknowledged review events are not automatically reprocessed by a parser update. Free tiers and upstream delivery do not guarantee continuous capture.
