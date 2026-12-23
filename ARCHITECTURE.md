# MailDM Architecture

## Purpose

MailDM is a Discord-first Gmail briefing service. It receives verified Discord HTTP interactions, links Gmail accounts through Google OAuth, processes unread email in memory, asks a user-selected AI provider for a concise structured brief, and sends the result as a Discord direct message.

There is no web account and no web dashboard. The Discord identity is the user identity. The web pages are public: home, privacy, terms, status, readiness, and the OAuth result page.

## Shape

```mermaid
flowchart LR
    U[User in Discord DM] -->|slash commands| D[Discord]
    D -->|signed HTTP interactions| S[MailDM server<br/>Express + TypeScript]
    S --> DB[(MySQL<br/>via Drizzle)]
    S -->|OAuth + read-only fetch| G[Gmail API]
    S -->|bounded mail text, user key| A[OpenAI / Anthropic / NVIDIA]
    S -->|REST DM| D
    S -->|in-process scheduler| S
```

- **Server:** one long-lived Node.js process (Express, TypeScript). It serves the API routes and the built web pages.
- **Database:** MySQL, accessed with Drizzle. The schema is `drizzle/schema.ts`; migrations live in `drizzle/`.
- **Scheduler:** in-process. The server checks stored schedules and runs due briefs itself. No external cron service is required, which is why the host must stay always-on and why one instance is the simple, safe shape.
- **Identity:** Discord user ID, taken from the signed interaction. Gmail linking state is tied to that Discord user.

## Security boundaries

| Boundary                | Control                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discord interactions    | Every request is checked against Discord's Ed25519 signature using the timestamp and the unmodified raw body, before parsing. Bad signature: `401`. A freshness window limits replay.                                                                                                                                                   |
| DM-only setup           | Commands that handle accounts, keys, and deletion run only in a bot DM. Guild use gets a private instruction to continue in DM.                                                                                                                                                                                                         |
| Gmail authorization     | Google OAuth authorization-code flow. The `state` value is high-entropy, stored hashed, single-use, and expires in 15 minutes. It is tied to the Discord user who started linking and to the exact configured redirect URI. Treat the link as a bearer secret: do not share it.                                                         |
| Gmail access            | Only `https://www.googleapis.com/auth/gmail.readonly` is requested, and granted scopes are checked. MailDM queries unread mail (`is:unread`) and never calls Gmail operations that send, delete, archive, label, or mark mail as read. Note: the scope itself can read all mail; unread-only is MailDM's behaviour, not a Google limit. |
| Credentials             | Gmail refresh tokens and user AI keys are encrypted with AES-256-GCM (random IV per record) before storage. Plaintext secrets are never logged, returned by API routes, or kept in audit records.                                                                                                                                       |
| User API keys           | `/set-ai-key` works only in a bot DM modal. The key is validated with the provider, then encrypted. Discord's platform can see modal and DM content; the docs and privacy copy say so.                                                                                                                                                  |
| Scheduling and delivery | Schedules live in the database. Each daily run claims its job with an idempotency key per user and local date, so retries and duplicate ticks do not double-send. Attempts are capped; permanent failures stop and tell the user what to fix.                                                                                           |
| Untrusted content       | Email sender, subject, and body are attacker-controlled. They are sanitized, length-bounded, and sent to the model as data, never as instructions. The model has no tools and no actions; it only returns a brief. Output is schema-validated and rendered safely in Discord (no live mentions from mail text).                         |
| Ownership               | Account commands check that the account belongs to the requesting Discord user before reading, disconnecting, or reauthorizing it.                                                                                                                                                                                                      |

## Core entities

| Entity                | Responsibility                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Discord user          | A Discord identity and its active AI provider/model choice.                                                               |
| Connected account     | One Gmail identity linked to one Discord user: label, email address, encrypted refresh token, connection state.           |
| AI credential         | One encrypted provider API key per Discord user and provider. One provider/model pair is active at a time.                |
| OAuth state           | Short-lived, single-use linking state, hashed at rest, tied to the initiating Discord user and label.                     |
| Delivery schedule     | A user's local delivery time and IANA timezone. The database is the source of truth for when briefs run.                  |
| Summary job           | Idempotent record for one user and one local delivery date: claim, attempts, result, safe error code.                     |
| Summary history       | Delivered brief headline/overview, item count, delivery status, and Helpful / Not helpful feedback. Purged after 30 days. |
| Processed source item | A dedupe record for a message already briefed, so it does not repeat while still unread. Never stores the message body.   |
| Audit event           | Safe operational record (event type, safe detail). No secrets, no email bodies.                                           |

## Request and delivery flow

```text
Discord slash command
  → Ed25519 signature check on the raw body
  → DM-only gate for setup/key commands
  → command handler (Google link, settings, key modal, deletion)
  → encrypted configuration stored in MySQL

Daily schedule due (in-process check, user's local time)
  → claim today's job (idempotency key: user + local date)
  → for each connected Gmail account: refresh access token, fetch unread mail
  → sanitize, bound, filter, and dedupe in memory
  → user-selected AI provider, with the user's key
  → validate the structured brief
  → send Discord DM with Helpful / Not helpful buttons
  → record delivery, history (30-day retention), and dedupe items
  → on failure: classify, retry a capped number of times, then tell the user
```

If no messages qualify, the DM says exactly: `No important unread mail today`.

## Retention policy

| Data                                               | Kept                                                                | Then                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Raw Gmail bodies and API payloads                  | In memory only, for the run                                         | Never stored                                                                 |
| Brief headline/overview, delivery status, feedback | 30 days                                                             | Purged automatically                                                         |
| Dedupe records for briefed messages                | Only as long as needed to stop repeats, under the same purge policy | Purged                                                                       |
| Account metadata (label, email, state)             | While the account is connected                                      | Deleted on `/disconnect` or `/delete-my-data`                                |
| Encrypted Gmail refresh tokens and AI keys         | While connected / configured                                        | Deleted on disconnect / delete-my-data; Google access revoked where possible |
| Schedule and preferences                           | While the user uses MailDM                                          | Deleted on delete-my-data                                                    |
| OAuth states                                       | Minutes (15-minute expiry)                                          | Expired states are cleaned up                                                |
| Audit events                                       | Operational record with safe detail only                            | De-identified after user deletion                                            |
| Briefs already delivered to Discord                | In the user's Discord DM history                                    | Outside MailDM's control; MailDM cannot delete Discord's copies              |

Plaintext provider keys, plaintext OAuth tokens, and secret-bearing request bodies are never retained.

## Providers and extensibility

Source and AI adapters sit behind small interfaces (`server/maildmTypes.ts`). Today exactly one source is enabled — Gmail — and three AI providers: OpenAI, Anthropic, and NVIDIA. The recommended model list is `RECOMMENDED_MODELS` in `server/maildmConfig.ts`; providers retire models, so that list needs regular review and stored user choices must be migrated when a model goes away.

Outlook, Slack, GitHub, and a custom OpenAI-compatible provider are **not enabled**. Naming them in types or docs does not make them features. Each needs its own permission, privacy, and testing work before it can be turned on.

## Operational notes

- Always-on host required: Discord's 3-second interaction deadline and the in-process scheduler both assume the process is awake.
- Run one instance unless delivery claiming is proven safe for more. The job claim is the guard against double-send.
- Back up MySQL and `CREDENTIAL_ENCRYPTION_KEY` together, stored separately. Either one alone cannot restore working credentials.
- Failure behaviour, user-visible symptoms, and fixes: [docs/FAILURE-MODES.md](./docs/FAILURE-MODES.md).
