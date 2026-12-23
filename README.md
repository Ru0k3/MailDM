# MailDM

[![CI](https://github.com/Ru0k3/MailDM/actions/workflows/ci.yml/badge.svg)](https://github.com/Ru0k3/MailDM/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Your unread Gmail, as one short Discord DM every morning. Read-only. Your own AI key.**

You open Discord. The brief is already there. You do not open Gmail first.

## Before / after

| Before                                                     | After                                                                               |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Open Gmail. Scan 40 unread mails. Guess which ones matter. | One DM at your time: what matters, why, and from which account.                     |
| College mail, work mail, and personal mail in three tabs.  | Connect more than one Gmail account. Each item says its account label.              |
| Newsletters hide the one mail with a deadline.             | Routine mail is left out. Quiet days say exactly: `No important unread mail today`. |

## Who this is for — and who it is not for

**For you if:**

- You already live in Discord and want mail to come to you there.
- You want a short daily brief, not another inbox to manage.
- You are fine bringing your own AI provider key (OpenAI, Anthropic, or NVIDIA). You pay that provider directly, only for your own briefs.
- You can self-host one small always-on server, or someone you trust hosts it for you.

**Not for you if:**

- You want a public sign-up product today. See the Google truth below — public Gmail access needs Google verification first.
- You want MailDM to reply, archive, delete, label, or mark mail as read. It never does any of that.
- You need Outlook, Slack, or GitHub sources. Gmail is the only source today.
- You do not want email content sent to an AI provider. A brief needs the model to read bounded parts of your unread mail.

## The Google truth (read this before you plan a launch)

MailDM asks Google for one scope: `gmail.readonly`. That is a **restricted scope**. Google treats it seriously, and so should you.

- **Testing mode:** only Gmail addresses you name as test users can connect (up to 100). They see an "unverified app" warning. **Google expires the authorization after 7 days**, refresh token included. So each connected account must re-consent about once a week. This is fine for a short test. It is a bad daily product.
- **Just you, one Gmail account:** use a Google project with the **Personal** user type. No verification, no 7-day expiry, no warning. But only the Google account that created the project can ever connect, and you cannot convert that project later.
- **You plus a few people you know:** an External project published to production can fit Google's personal-use exception. Users still see the unverified warning, and the project has a 100-new-user lifetime cap that cannot be reset.
- **Public launch:** you need restricted-scope verification, a verified domain you own, a privacy policy on that domain, a demo video, and an annual third-party security assessment (CASA). Plan weeks, not days. See [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).

One more scope truth: `gmail.readonly` can read all mail and settings. MailDM _chooses_ to query unread mail only (`is:unread`). Google does not enforce "unread only" for us.

## How it works

```mermaid
sequenceDiagram
    participant You
    participant Discord
    participant MailDM
    participant Gmail
    participant AI as Your AI provider
    You->>Discord: /connect provider:gmail label:Work
    Discord->>MailDM: signed interaction (Ed25519 checked)
    MailDM-->>You: private Google link (15 minutes, single use)
    You->>Gmail: consent to gmail.readonly
    Gmail-->>MailDM: refresh token (encrypted before storage)
    You->>Discord: /set-ai-provider, /set-model, /set-ai-key, /set-time
    Note over MailDM: daily, at your local time
    MailDM->>Gmail: fetch unread mail (read-only)
    MailDM->>AI: bounded mail text, your key
    AI-->>MailDM: structured brief (validated)
    MailDM-->>You: Discord DM + Helpful / Not helpful buttons
```

MailDM never sends email, deletes email, archives email, labels email, or marks email as read.

## Quickstart

### The 2-minute look (no Gmail, no AI key)

If a MailDM bot is already running and you can DM it:

```text
/sample
/start
/help
```

`/sample` shows an illustrative brief. It uses no Gmail access and no AI key. It is a sample, not your mail.

### Full self-host

You need: Node.js 24+, pnpm, a MySQL database, a Discord application, a Google Cloud project, and a stable public HTTPS domain. The server must stay on — Discord expects a reply within 3 seconds, so a sleeping free tier will break commands.

```bash
git clone https://github.com/Ru0k3/MailDM.git
cd MailDM
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env   # then fill in every value; never commit .env
pnpm db:migrate
pnpm build
pnpm start
```

Then point Discord and Google at your domain and run the first DM test. The full step-by-step guide, in the right order, is [SETUP_AND_TEST.md](./SETUP_AND_TEST.md). Prefer to be asked one decision at a time? Use [docs/INTERACTIVE-SETUP.md](./docs/INTERACTIVE-SETUP.md) with any coding agent.

### Environment variables

| Variable                      | Purpose                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                | MySQL connection string. Required. Use TLS for any non-local database.                                                                                  |
| `VITE_DISCORD_APPLICATION_ID` | Same public id, set at build time so the website install button works.                                                                                  |
| `DISCORD_APPLICATION_ID`      | Discord application ID, for slash-command registration.                                                                                                 |
| `DISCORD_PUBLIC_KEY`          | Discord public key, used to verify interaction signatures.                                                                                              |
| `DISCORD_BOT_TOKEN`           | Bot token, used to register commands and send DMs.                                                                                                      |
| `GOOGLE_CLIENT_ID`            | Google OAuth web client ID.                                                                                                                             |
| `GOOGLE_CLIENT_SECRET`        | Google OAuth web client secret.                                                                                                                         |
| `GOOGLE_REDIRECT_URI`         | Exact HTTPS callback: `https://<your-domain>/api/auth/google/callback`.                                                                                 |
| `CREDENTIAL_ENCRYPTION_KEY`   | Base64-encoded 32-byte key for AES-256-GCM. Generate with `openssl rand -base64 32`. Back it up; losing it means stored tokens and keys cannot be read. |
| `PORT`                        | Port to listen on. Default `3000`. Your host may set this for you.                                                                                      |

Never paste a bot token, client secret, AI key, database password, or encryption key into Discord, GitHub, source code, or chat.

## Commands

Run these in a **direct message with the MailDM bot**. Setup and key commands are DM-only on purpose.

| Command                                                 | What it does                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `/start`                                                | Explains onboarding.                                                                                       |
| `/sample`                                               | Shows an illustrative brief. No Gmail or AI key needed.                                                    |
| `/help`                                                 | Lists the commands.                                                                                        |
| `/connect provider:gmail [label]`                       | Creates a 15-minute, single-use Google link for one Gmail account. Do not share the link.                  |
| `/accounts`                                             | Lists your connected Gmail accounts and their account IDs.                                                 |
| `/disconnect account_id:<id>`                           | Revokes Google access where possible, then deletes the local encrypted token and account data.             |
| `/reauthorize account_id:<id>`                          | Creates a new Google link for an account that needs re-consent. In Testing mode, expect this about weekly. |
| `/set-ai-provider provider:<openai\|anthropic\|nvidia>` | Selects your AI provider and its default model.                                                            |
| `/set-model model:<model>`                              | Selects a recommended model for the active provider.                                                       |
| `/set-ai-key`                                           | Opens a DM-only modal for your provider key. The key is checked, then encrypted before storage.            |
| `/set-time time:HH:MM timezone:<IANA name>`             | Sets daily delivery in your timezone, e.g. `time:08:00 timezone:Asia/Kolkata`.                             |
| `/settings`                                             | Shows your setup. Optional `provider`, `model`, `time`, and `timezone` options update it.                  |
| `/summary-now`                                          | Runs a real brief now, through the same pipeline as the daily one.                                         |
| `/delete-my-data confirm:DELETE`                        | Permanently deletes your Gmail links, encrypted AI keys, schedule, summary history, and preferences.       |

Each delivered brief has **Helpful** and **Not helpful** buttons. Your choice is stored with that delivery record.

## AI providers

You bring your own key. MailDM sends bounded unread-mail text to the provider you picked, with your key, and validates the structured reply before it DMs you.

| Provider  | Key from                   | Notes                                                                         |
| --------- | -------------------------- | ----------------------------------------------------------------------------- |
| OpenAI    | Your OpenAI API account    | Responses API, with provider-side response storage disabled (`store: false`). |
| Anthropic | Your Anthropic API account | Messages API.                                                                 |
| NVIDIA    | Your NVIDIA API account    | OpenAI-compatible inference API.                                              |

Model names change as providers retire old models. The current recommended list lives in one place: `RECOMMENDED_MODELS` in [`server/maildmConfig.ts`](./server/maildmConfig.ts), and `/set-model` offers exactly those choices. Check that file before you quote a model name anywhere.

A custom OpenAI-compatible provider is not enabled. Outlook, Slack, and GitHub sources are not enabled either.

## Privacy, in plain words

- **Raw email bodies are not stored.** Mail is fetched, bounded, and processed in memory.
- **Brief text is kept for 30 days, then purged.** That is the headline and overview of each delivered brief, plus delivery status and your Helpful / Not helpful choice. It is derived from your mail, so we say so plainly.
- **Dedupe IDs** (which messages were already briefed, so they do not repeat) are kept only as long as they are needed for that job, under the same purge policy.
- **Gmail refresh tokens and AI keys are encrypted** with AES-256-GCM before storage. Plaintext secrets are never logged or returned by the API.
- **Discord can see DM and modal content.** Your AI key and your briefs pass through Discord's platform. That is true of any Discord bot. Use a provider key you can rotate or scope.
- **Your AI provider sees bounded mail text.** That is how the brief is made. Check your provider's retention terms for your key and plan.
- **Delete means delete.** `/disconnect` removes one account. `/delete-my-data confirm:DELETE` removes your MailDM data. Briefs already delivered stay in your Discord DM history — MailDM cannot delete Discord's copies. You can also remove access any time at `myaccount.google.com/permissions`.

More detail: [ARCHITECTURE.md](./ARCHITECTURE.md) and [SECURITY.md](./SECURITY.md).

## Honest limits

- **Gmail only.** No Outlook, Slack, or GitHub yet.
- **Unread only, bounded.** Each run looks at a limited set of unread messages per account (see `SUMMARY_LIMITS` in `server/maildmConfig.ts`), newest first. A huge old unread backlog will not all fit in one brief, and an old unread mail can look like today's news.
- **The brief can be wrong.** A model can miss an item, promote a routine mail, or misread a deadline. Mail text is treated as untrusted data, never as instructions, and output is validated — but no filter is perfect. Check Gmail before you act on anything important.
- **One brief per day is the design.** `/summary-now` runs the same daily pipeline. Do not expect a second full brief the same day to repeat mail you already saw; dedupe stops repeats.
- **Testing mode breaks weekly.** See the Google truth above. That is Google's rule, not a MailDM bug.
- **Delivery needs an always-on host and open DMs.** If the server sleeps, the database is down, or you block the bot / close DMs, the brief cannot arrive. See [docs/FAILURE-MODES.md](./docs/FAILURE-MODES.md).
- **Your key, your bill.** Briefs are charged to your provider account. More connected accounts means more mail text per brief and more cost.
- **No web dashboard.** Setup and control happen in Discord DMs. The web pages are the public home, privacy, terms, status, and OAuth result pages.

## Development

```bash
pnpm check   # type check
pnpm test    # unit tests (no live credentials needed)
pnpm build
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you open a pull request. Integration references are in [SOURCES.md](./SOURCES.md). Current open work is in [todo.md](./todo.md).

## License

[MIT](./LICENSE)
