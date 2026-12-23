# Interactive Setup: Answer One Question at a Time

This guide is for a coding agent setting up MailDM with a human. It is also readable by a human alone.

## How to use this guide (agent instructions)

1. Ask **one decision at a time**. Wait for the answer. Do not dump the whole list.
2. For each decision, show the options, the trade-off in one short line each, and mark the default with ★.
3. Follow the branch the answer selects. Skip questions the branch makes pointless.
4. Never ask the human to paste a secret into chat. Secrets go into the host's env settings or a private `.env` file. Ask only: "Is it set? Yes/no."
5. After the last decision, show the **confirm-back card** (end of this file) filled in, and wait for a yes before changing anything outside the repo: creating cloud projects, setting Discord/Google endpoints, deploying, or inviting users.
6. Then execute in the order of [SETUP_AND_TEST.md](../SETUP_AND_TEST.md): database → Discord app → Google project → env → build/start → endpoints → DM test. Report each step done, with proof (command output, page loaded, DM received), not promises.
7. If a step fails, go to [FAILURE-MODES.md](./FAILURE-MODES.md), name the failure, and fix that one thing before moving on.

Plain-language rule: short sentences. Explain a term the first time you use it. Example: "Testing mode means Google disconnects each Gmail account after 7 days."

---

## Decision 1 — Who will use this instance?

This decides the Google path. It is the most important answer.

- **A. Just me, one Gmail account** ★ if solo — Google **Personal** user type. No verification, no weekly re-consent. But only your Google account can ever connect, and the project can never be converted.
- **B. Me plus named testers, short test** — External + Testing. Up to 100 named Gmail addresses. Unverified-app warning. **Each account disconnects after 7 days** and must re-consent.
- **C. Me plus a few people I know, long term** — External + published to production, personal-use exception. No weekly disconnect. Warning stays. Hard cap of 100 new users for the life of the project.
- **D. The public** — External + verified. Restricted-scope verification, verified domain, demo video, annual paid CASA security assessment. Weeks of work. Read [GOOGLE_VERIFICATION.md](../GOOGLE_VERIFICATION.md) before choosing this.

Branching:

- A → Decision 2, then 4 (hosting). Skip tester questions.
- B → ask for the tester Gmail addresses by name. Warn about the 7-day rule in writing.
- C → confirm every user is known personally and total users stay well under 100. If not, stop and re-choose.
- D → stop setup. Do the verification plan first; a working test instance (path B) can run in parallel on a separate Google project.

## Decision 2 — How many Gmail accounts per person?

- **A. One** ★ — simplest. Works on every Google path.
- **B. Two or more, with labels** (e.g. Work, College, Personal) — supported, each item in the brief shows its label. Not possible on the Personal path (Decision 1A), because only the creator's account can connect. More accounts = more mail text per brief = more AI cost.

If B and Decision 1 was A: go back. One of the two answers must change.

## Decision 3 — Do you already have an AI provider key?

- **A. OpenAI** ★ if you already pay for OpenAI API access — Responses API, response storage disabled.
- **B. Anthropic** — Messages API. Pick this if your key/billing is already there.
- **C. NVIDIA** — OpenAI-compatible inference API. Pick this if your key/billing is already there.
- **D. No key yet** — you must create a provider account and billing first. MailDM has no built-in AI and no shared key. Your briefs are charged to your key.

Then: model choice comes from the choices `/set-model` offers, which come from `RECOMMENDED_MODELS` in `server/maildmConfig.ts`. Do not pick a model name from memory or from this guide; providers retire models. Default model for the provider is fine to start ★.

Also say this out loud before they paste a key anywhere: the key is entered in a Discord DM modal, encrypted before storage, and Discord's platform can see modal content. Use a key you can rotate or scope.

## Decision 4 — Where will it run?

Requirements, whatever you pick: always-on (no sleep/scale-to-zero — Discord needs a reply within 3 seconds and the daily scheduler runs in-process), MySQL, stable public HTTPS domain.

- **A. A small VPS / home server you control** ★ if you already have one — full control, you own updates, TLS, and backups. Docker Compose with app + MySQL + a TLS reverse proxy is the simple shape.
- **B. A PaaS with MySQL** (for example Railway, or Coolify on your own server) — less ops work. Check MySQL is really offered; several PaaS databases are Postgres-only, which does not fit. Check the instance does not sleep.
- **C. A PaaS with external MySQL** (for example Render or Fly.io plus a separate MySQL) — works, but two services to run and pay for. Free sleeping tiers do not work for Discord.
- **D. Oracle Cloud Always Free** — free VM and MySQL options exist, in your home region only. Most ops work, and signup/region problems are common. Only pick this if the account already works.

Ask next: **Do you already own a domain for this?**

- Yes ★ — use a subdomain, e.g. `maildm.example.com`.
- No — get one before continuing. Discord and Google need exact stable URLs; a temporary preview URL breaks both, and public verification needs a domain you own.

## Decision 5 — What time should the brief arrive?

- **A. 08:00 in your timezone** ★ — set with `/set-time time:08:00 timezone:<IANA name>`, e.g. `Asia/Kolkata`.
- **B. Another time** — 24-hour `HH:MM`, plus the exact IANA timezone name. A fixed offset like `+05:30` is not a timezone; it breaks daylight-saving changes.

Note: nothing delivers until Gmail is connected, provider/model/key are set, and `/set-time` has run. There is no default schedule.

## Decision 6 — Privacy and retention: is the default acceptable?

State the defaults, then ask for a yes:

- Gmail access is read-only (`gmail.readonly`); MailDM queries unread mail and never changes mail state.
- Raw email bodies are not stored. Brief headline/overview text is kept **30 days**, then purged.
- Bounded mail text goes to your chosen AI provider with your key. Discord can see DM/modal content.
- `/disconnect` removes one account; `/delete-my-data confirm:DELETE` removes your MailDM data. Delivered briefs remain in Discord DM history.

- **A. Yes, proceed** ★
- **B. No** — stop. Which line is the problem? Some are design facts (Discord/provider visibility); changing them means changing the product, not a setting.

## Decision 7 — Who else gets invited, and when?

- **A. Nobody until my own DM test passes** ★ — always the right first step.
- **B. Named testers after my test passes** — only on Google paths B/C/D above, with the limits of that path told to them first (weekly re-consent on Testing; warning screen; bring-your-own AI key and its cost).
- **C. Public sign-up** — only after Google verification and CASA are complete. If Decision 1 was not D, this answer is not available yet.

---

## Confirm-back card

Agent: fill this in from the answers. Show it. Wait for an explicit yes. Then execute.

```text
MailDM setup — please confirm

Who:            [just me / named testers: <names> / few known users / public after verification]
Google path:    [Personal / External Testing (7-day re-consent) / External production, personal-use / verified public]
Gmail accounts: [one / multiple with labels]
AI provider:    [OpenAI / Anthropic / NVIDIA] — my own key, my own bill
Model:          [provider default from /set-model choices]
Hosting:        [VPS / PaaS + MySQL / PaaS + external MySQL / Oracle] — always-on, no sleep
Domain:         https://<domain>
Brief time:     [HH:MM] [IANA timezone]
Retention:      raw bodies never stored; brief text 30 days, then purged
Invites:        [nobody yet / named testers after my test / public after verification]

Secrets will go only into host env settings or a private .env — never into chat.
Reply "yes" to start, or tell me which line to change.
```

## After confirmation: execution checklist

1. Clone, `corepack enable`, `pnpm install --frozen-lockfile`, copy `.env.example` to `.env`.
2. Create MySQL database; set `DATABASE_URL` (TLS if non-local); apply `drizzle/` migrations as the release step.
3. Generate `CREDENTIAL_ENCRYPTION_KEY` with `openssl rand -base64 32`; confirm backup stored separately.
4. Create Discord application and bot; set `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_BOT_TOKEN`; install bot + `applications.commands` scopes into a private server.
5. Create Google project for the chosen path; enable Gmail API; declare only `gmail.readonly`; create Web OAuth client with redirect `https://<domain>/api/auth/google/callback`; set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.
6. `pnpm build`, `pnpm start`, HTTPS on the domain. Load `/` and the status page.
7. Set Discord Interactions Endpoint URL to `https://<domain>/api/discord/interactions`. Verify slash commands appear in a bot DM.
8. DM test in order: `/sample` → `/start` → `/connect provider:gmail label:<label>` → `/accounts` → `/set-ai-provider` → `/set-model` → `/set-ai-key` → `/set-time` → `/settings` → `/summary-now`.
9. Safety checks from [SETUP_AND_TEST.md](../SETUP_AND_TEST.md) step 7: mail still unread, bad key not saved, disconnect purges, logs contain no secrets or bodies.
10. Report: what is live, the domain, the Google path and its limit, when the first daily brief will arrive, and what is still not done.
