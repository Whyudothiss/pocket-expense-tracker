# Pocket

An expense tracker for Singapore, built around automatic payment capture rather than per-purchase data entry.

React · TypeScript · Cloudflare Workers · D1 · WebAuthn

## Features

- Apple Pay contactless intake through an authenticated Shortcuts endpoint.
- Conservative DBS/POSB/OCBC alert parsing for purchases, NETS, PayNow, PayLah and incoming/outgoing transfers where alerts are available.
- A Gmail Apps Script adapter with minute-based polling, sender authentication checks, retry identifiers and overlapping scan checkpoints.
- Invite-only passkeys, separate private accounts and revocable intake credentials.
- A dashboard, daily transactions, categories, monthly budgets and editable records.
- Immutable source evidence, user overrides and cautious cross-source duplicate matching.
- Original-currency amounts and visible route coverage instead of assumed completeness.
- A responsive web app with an iPhone Home Screen manifest.

## Architecture

```mermaid
flowchart LR
    W[Wallet automation] -->|Scoped token| I[Worker intake]
    G[Gmail adapter] -->|Scoped token| I
    I --> P[Validation and parsing]
    P --> D[(D1)]
    R[React web app] -->|Passkey session| A[Private API]
    A --> D
```

Source events and normalized transactions remain separate from editable overrides. Replayed source IDs are idempotent. Ambiguous bank alerts become review events rather than guessed expenses. [Architecture](docs/architecture.md) · [API contract](docs/api.md).

## Project structure

| Directory              | Purpose                                                 |
| ---------------------- | ------------------------------------------------------- |
| `web/`                 | React interface and styles                              |
| `worker/`              | Authentication, private APIs and ingestion              |
| `shared/`              | Models, money handling and bank-email parsing           |
| `migrations/`          | D1 schema and immutable-evidence constraints            |
| `public/integrations/` | Gmail adapter and Wallet intake contract                |
| `test/`                | Synthetic parser, API, authentication and adapter tests |
| `data/`, `src/`        | Source registry and coverage model                      |
| `scripts/`             | Provisioning and local utilities                        |

## Development

Node.js 22.12+ is required.

```sh
npm ci
npm run check
```

`npm run check` runs TypeScript checking, a production frontend build and the test suite. API tests exercise the actual SQL migration using SQLite. Financial fixtures are synthetic; passing tests does not establish bank or phone compatibility.

`wrangler.example.jsonc` is the portable configuration template. Deployment-specific `wrangler.jsonc`, local state, credentials, personal setup notes and real financial evidence are intentionally untracked.

## Scope and limitations

This is a limited MVP. The implemented intake routes require one-time source configuration and real device/email validation. Fields visible in the Shortcuts editor do not prove successful background capture.

Recurring charges/GIRO and non-Apple-Pay card refunds are excluded. A Wallet refund trigger is not assumed. Unknown payment channels remain unknown. Foreign amounts are preserved and are not silently added to SGD totals; automatic FX conversion and shared couple spending are not implemented.

Bank delivery, iOS automation behavior and free-service quotas can delay or interrupt capture. Two-minute delivery is a target, not a guarantee. The app displays route evidence and ingestion health rather than claiming complete spending coverage.
