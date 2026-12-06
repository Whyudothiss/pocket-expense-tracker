# MVP API

All bodies are JSON. Maximum request size is 20,000 bytes. Responses are no-store JSON. Errors use `{ "error": "..." }`. Browser mutations require the configured exact Origin and a passkey session. Intake accepts only a source-scoped bearer token, never an owner ID supplied by the caller.

## Apple Pay intake

POST `/api/ingest`, header `Authorization: Bearer <64-hex token>`:

```json
{
  "version": 1,
  "source": "apple_pay",
  "eventId": "stable-uuid",
  "amount": "12.34",
  "currency": "SGD",
  "merchant": "Merchant from trigger",
  "occurredAt": "2026-11-28T12:30:00+08:00",
  "kind": "purchase"
}
```

Amount is a positive decimal **string** with ISO currency-appropriate precision. Currency is required even for dollar-denominated payments. `kind` defaults to purchase; an explicit actual refund event can use refund. The token must be bound to the owner's card. This endpoint never claims a Wallet refund trigger exists.

## Bank-email intake

POST `/api/ingest` using a bank_email token:

```json
{
  "version": 1,
  "source": "bank_email",
  "eventId": "gmail:stable-message-id",
  "provider": "dbs",
  "sender": "ACTUAL-CONFIGURED-SENDER@dbs.com",
  "authenticationPassed": true,
  "subject": "Original alert subject",
  "body": "Original alert plain text",
  "emailReceivedAt": "2026-11-28T12:30:00+08:00"
}
```

This is a contract example, not a real bank format. Sender/provider are configured and checked by the user-owned Gmail adapter. Gmail authentication checks must pass. A spoofed sender string by itself is not authentication; the bearer token authorises the adapter. Provider is dbs, posb or ocbc. A bound token must match that provider and any account suffix; an unbound token maps a unique known suffix where possible.

The candidate parser supports explicit ISO currency amounts (or S$), direction, merchant/counterparty and known payment wording. DBS completed-card and outgoing PayNow confirmations use the `To:` merchant/recipient; incoming PayNow alerts use the `From:` sender and remain transfers. Gmail's wrapped lines and starred field labels are normalized. Supported payment times include ISO timestamps, `Date & Time: DD Mon HH:mm (SGT)` paired with the card request's `DD/MM/YY` date, and PayNow's `on DD Mon YYYY HH:mm SGT`. Invalid or conflicting dates are reviewed; absent payment times and PayNow confirmations without a payment year use explicitly labelled email time. Unknown layouts, multiple amounts or ambiguous directions are `review`, not transactions. Recurring/GIRO and non-Apple-Pay card-refund emails are `excluded`. A clearly identified Apple Pay refund alert with an incoming credit can be parsed as a refund, but its availability remains unverified. OTP/security emails are excluded without retaining their content.

A durable response is HTTP 201 with `{eventId,outcome,transactionId,message}`. Exact retries return 200 and `duplicate:true`. For new intake, `transactionId` identifies the immutable source transaction and is stable on retries; `/api/tracker` projects matching source transactions into a single expense. Parsed means a candidate transaction was created/matched; it never verifies a route. Review/excluded acknowledge storage without inventing spending. A changed payload for an existing eventId returns 409. Busy intake returns 503 plus Retry-After; retain and retry the unchanged event automatically.

Successful DBS `NETS Scan & Pay` confirmations with an explicit amount, source account and recipient are outgoing expenses with `channel: nets`. Their supported `DD Mon HH:mm SGT` timestamp has no year, so email receipt time is used and labelled unless an explicit payment year is supplied. Conflicting dates/times and unsuccessful confirmations stay in review. Numeric HTML entities and copied single-column field tables are normalized before parsing.

The historical route ID `physical_card` groups generic card and NETS purchases for compatibility. It does not prove a physical card was used. Generic card confirmations keep `channel: unknown`; the UI labels them as card payments with an unknown channel. A matching Wallet event may describe the same purchase, subject to cross-source matching at the precision supplied by each source.

## Private browser APIs

- `POST /api/auth/register/options` with `{invite}`, then `/verify` with `{response}`: consume a valid one-time invitation and register a passkey. No public sign-up.
- `POST /api/auth/login/options` then `/verify`: discoverable passkey sign-in. User verification required.
- `GET /api/auth/me`: returns `{user,session}` for a valid session without renewing inactivity. Session metadata is `{idleExpiresAt,expiresAt,serverNow}` in Unix milliseconds; `idleExpiresAt` is capped at the absolute expiry.
- `POST /api/session/activity`: same-origin cookie-authenticated activity acknowledgement; returns `{session}` with a renewed 30-minute inactivity deadline, capped at the original 12-hour expiry. No client timestamp is accepted. Expired/revoked sessions return 401 and cannot be revived. This is separate from the passkey-attempt rate limit.
- `POST /api/auth/logout`: revokes the current server session and clears its cookie.
- `GET /api/tracker`: current owner's transactions, instruments, token metadata (never secrets), latest health events, coverage evidence, budgets and session metadata. `completeCoverage` is always false for this MVP. Reads and automatic polling never renew inactivity.
- `POST /api/duplicates`: `{firstId,secondId,decision}` where decision is `combined`, `separate` or `review`. Requires an owned possible cross-source pair. Combine retains the details on `firstId` and counts the pair once; separate persists the choice and splits an existing combination; review removes a prior separate choice and restores matching. Conflicting/stale pair choices return 409. Original transactions and source evidence are never deleted or overwritten. Apply migration 0005 first. Tracker expenses include `sources`, `duplicateCandidates`, `combinedWith` and `separatedWith` for review controls; both unresolved records count separately unless excluded. Same-source events can never be combined by this API.
- `POST /api/instruments`: `{label,provider,last4?}`. Alias and optional last four digits only.
- `POST /api/tokens`: `{label,source,instrumentId?}`. Returns the secret once; Apple Pay requires an owned instrument. `DELETE /api/tokens/:id` revokes it.
- `PATCH /api/transactions/:id`: any of merchant, amountMinor, currency, category, flow, note, excluded, and rememberCategory. Original evidence, owner/source/direction/time cannot be overwritten. Flows: expense, income, transfer, refund. Own-account movement must be classified transfer to stay outside spending.
- `PUT /api/budgets`: `{month:"YYYY-MM",totalMinor,categories:[{category,amountMinor}]}` in SGD minor units. Atomically replaces the owner's complete plan for that month. Total and category amounts must be nonnegative safe integers; categories must be unique spending categories (no Income), and their combined amount must not exceed the total. Omitted or zero-valued categories have no category limit; their spending still counts toward the monthly total. `categories:[]` sets just a monthly total. The tracker returns `monthlyBudgets:[{month,amount_minor}]` alongside category `budgets`. Migration 0004 preserves existing category budgets and seeds each owner's monthly total from their sum. Copying the previous calendar month fills a browser draft; only saving writes the target month, leaving the source unchanged.
- `POST /api/coverage`: `{eventId,kind,iosMajor?,reference,testedAt,notes,confirmRealTest:true}`. Requires an actual owned parsed event, mapped instrument and correct evidence kind (`ios26_device` with iosMajor 26, or `redacted_real_email`). No synthetic/automatic verification. A private evidence reference is an attestation, not independent proof.
- `DELETE /api/coverage/:id`: remove invalidated evidence.
- `GET /api/events/:id`: owned redacted evidence for debugging.

No API exists for manual per-payment transaction creation. Incoming bank transfers default to transfers. Outgoing PayNow/PayLah payments default to expenses; correct personal transfers using transaction edits. Monetary accounting never silently adds different currencies together.

OCBC outgoing `PayNow transfer made` (mobile or UEN recipient) and `NETS QR payment made` bodies are supported. Forwarded envelope From/To fields are unnecessary for parsing. The payment body supplies the recipient, explicit currency/amount, `Date`, `Time`, source account suffix and reference number. Both `13:44 PM SGT` and `01:22pm SGT` use Singapore payment time at minute precision. The last four digits come from `From your account`, never the recipient mobile number. These routes create outgoing expenses; NETS uses `physical_card` with `channel: nets`. Missing, duplicate or invalid required fields stay in review.

Select OCBC when adding a card/account alias, then select that alias for a Wallet or Gmail connection. Existing databases require migration `0006_ocbc_instruments.sql` before saving OCBC aliases. Gmail still requires an exact configured OCBC sender under `ocbc.com` and aligned Gmail authentication; copied/forwarded text is not sender authentication. Update an existing Apps Script installation with the current adapter to enable OCBC. Parser tests do not verify live delivery or automatically record Coverage evidence.
