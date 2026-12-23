# MailDM Setup and Test Guide

This guide self-hosts MailDM on any always-on host. No single platform is required.

Want to be asked one decision at a time instead? Give [docs/INTERACTIVE-SETUP.md](./docs/INTERACTIVE-SETUP.md) to a coding agent and answer its questions.

## Before you begin

Decide who will use this instance. That choice changes the Google setup:

| Who                                       | Google path                           | What to expect                                                                                                                                        |
| ----------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Just you, one Gmail account               | **Personal** user type                | No verification, no 7-day expiry. Only the project creator's Google account can connect, ever. The choice cannot be converted later.                  |
| A short test with named people            | **External**, Testing status          | Only named test users (up to 100) can connect. Unverified-app warning. **Authorization expires after 7 days** — re-consent about weekly, per account. |
| You plus a few people you know, long term | **External**, published to production | Can fit Google's personal-use exception. Unverified warning stays. 100-new-user lifetime cap on that project, cannot be reset.                        |
| The public                                | **External**, verified                | Restricted-scope verification + annual CASA security assessment. Weeks of work. See [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).               |

Do not invite public users before verification is done.

**Secret rule:** never paste a bot token, Google client secret, AI key, database password, or encryption key into Discord, GitHub, source code, or chat. Secrets go only in your host's environment-variable settings, or in a local `.env` file that is never committed.

You will need:

- A stable public HTTPS domain you control, e.g. `https://maildm.example.com`. Discord and Google both need exact URLs on it. A temporary preview URL will break both.
- An always-on host. Discord expects an interaction reply within 3 seconds. A tier that sleeps when idle will fail commands while it wakes.
- MySQL (MailDM's schema is MySQL; a Postgres-only free tier does not fit without an external MySQL).
- Node.js and pnpm (via Corepack).
- A Discord account and a Google account.

Below, `https://YOUR-MAILDM-DOMAIN` means your domain.

## 1. Get the code and install

```bash
git clone https://github.com/Ru0k3/MailDM.git
cd MailDM
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
```

Do not fill `.env` yet. You will create the values in steps 2–4, in order.

## 2. Create the database

1. Create a MySQL database and a user for MailDM on your host, or use a managed MySQL.
2. Put its connection string in `.env` (or your host's env settings) as `DATABASE_URL`. Use TLS for any database that is not on the same machine.
3. Apply the migrations shipped in `drizzle/` as your deploy/release step, before the app serves traffic:

   ```bash
   pnpm db:migrate
   ```

   Migrations are reviewed files in the repo; a deploy should apply them, not generate new ones. Do not use `pnpm db:push` in production — it generates migrations first.

4. Generate the credential encryption key and store it as `CREDENTIAL_ENCRYPTION_KEY`:

   ```bash
   openssl rand -base64 32
   ```

   Back this key up somewhere safe and private. If you lose it or change it, stored Gmail tokens and AI keys cannot be read, and every user must reconnect and re-enter keys.

## 3. Create the Discord application

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a new application. Name it MailDM (or your instance name).
2. **General Information:** copy the **Application ID** to `DISCORD_APPLICATION_ID` and the **Public Key** to `DISCORD_PUBLIC_KEY`.
3. **Bot:** add a bot, then copy its token to `DISCORD_BOT_TOKEN`. Reset the token if it was ever exposed. MailDM does not need the Message Content Intent — slash commands do not use it.
4. **Installation:** keep the `bot` and `applications.commands` scopes. Install the app into a private test server you control. Users must share a server with the bot (or have the app installed) and allow DMs from server members, or the bot cannot DM them.
5. **General Information → Interactions Endpoint URL:** set it after the server is running (step 5). Discord sends a signed validation ping; MailDM answers only after verifying the signature.

## 4. Create the Google project

1. Create a Google Cloud project for this instance. Use a separate project for testing and for any later production launch — Google policy requires that split.
2. Enable the **Gmail API**.
3. In Google Auth Platform, set the user type for the path you chose above:
   - **Personal** for solo use, or
   - **External** for named testers / few known users / public.
4. For External + Testing: add only your chosen Gmail addresses as test users. Remember the 7-day expiry.
5. Declare the single Gmail scope:

   ```text
   https://www.googleapis.com/auth/gmail.readonly
   ```

6. Create a **Web application** OAuth client. Add this exact Authorized redirect URI:

   ```text
   https://YOUR-MAILDM-DOMAIN/api/auth/google/callback
   ```

7. Copy the client ID to `GOOGLE_CLIENT_ID` and the client secret to `GOOGLE_CLIENT_SECRET`. Set `GOOGLE_REDIRECT_URI` to the same redirect URI, character for character.

## 5. Configure, build, and start

Your environment should now have every value:

| Variable                    | Where it came from                                     |
| --------------------------- | ------------------------------------------------------ |
| `DATABASE_URL`              | Step 2                                                 |
| `CREDENTIAL_ENCRYPTION_KEY` | Step 2 (`openssl rand -base64 32`)                     |
| `DISCORD_APPLICATION_ID`    | Step 3, General Information                            |
| `DISCORD_PUBLIC_KEY`        | Step 3, General Information                            |
| `DISCORD_BOT_TOKEN`         | Step 3, Bot                                            |
| `GOOGLE_CLIENT_ID`          | Step 4, OAuth client                                   |
| `GOOGLE_CLIENT_SECRET`      | Step 4, OAuth client                                   |
| `GOOGLE_REDIRECT_URI`       | `https://YOUR-MAILDM-DOMAIN/api/auth/google/callback`  |
| `PORT`                      | Optional. Default `3000`; many hosts set this for you. |

```bash
pnpm build
pnpm start
```

Put the app behind HTTPS on your domain (your host, or a reverse proxy such as Caddy or nginx). Then:

1. Open `https://YOUR-MAILDM-DOMAIN/` — the home page should load.
2. Open the status page. Treat it as a setup checklist, not proof that delivery works. The real proof is the DM test in step 6.
3. In the Discord Developer Portal, set **Interactions Endpoint URL** to:

   ```text
   https://YOUR-MAILDM-DOMAIN/api/discord/interactions
   ```

   Save it. If Discord rejects it, the server is not reachable over HTTPS, or `DISCORD_PUBLIC_KEY` is wrong.

4. MailDM registers its slash commands on startup. Verify, do not assume: open a DM with the bot and type `/`. You should see `/start`, `/sample`, `/help`, `/connect`, and the rest. If commands are missing, check the server logs for the registration result and confirm `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN`.

## 6. Test the Discord user journey

Open a **direct message with the MailDM bot**. Setup and key commands reject server/guild use and tell you to continue in DM. That is on purpose.

| Step                  | Command                                      | Expected result                                                                                                                                                                                   |
| --------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See the value first   | `/sample`                                    | An illustrative brief. No Gmail access, no AI key.                                                                                                                                                |
| Begin setup           | `/start`                                     | The private onboarding sequence.                                                                                                                                                                  |
| Connect Gmail         | `/connect provider:gmail label:Work`         | A 15-minute, single-use Google link. Open it in a normal browser, pick the right Google account, and consent. Do not share the link — whoever opens it links their Gmail to your Discord account. |
| Confirm linking       | `/accounts`                                  | Your label, Gmail address, and `connected` status. Repeat `/connect` for another account with a different label.                                                                                  |
| Select provider       | `/set-ai-provider provider:openai`           | Provider set, with its default model. `anthropic` and `nvidia` also work.                                                                                                                         |
| Select model          | `/set-model model:<choice>`                  | Pick from the choices Discord offers. They come from `RECOMMENDED_MODELS` in `server/maildmConfig.ts` for your provider.                                                                          |
| Add key privately     | `/set-ai-key`                                | A modal opens in DM. Enter your provider key. It is checked, then encrypted and stored. A bad key is not saved.                                                                                   |
| Set daily time        | `/set-time time:08:00 timezone:Asia/Kolkata` | Daily delivery stored in your local time. Use your own IANA timezone name.                                                                                                                        |
| Inspect setup         | `/settings`                                  | Gmail-account count, active provider/model, and schedule.                                                                                                                                         |
| Generate a real brief | `/summary-now`                               | A real brief by DM, through the same pipeline as the daily run. If nothing qualifies, the DM says exactly `No important unread mail today`.                                                       |

Each delivered brief includes **Helpful** and **Not helpful** buttons. Choosing either stores only that feedback value with the delivery record.

## 7. Verify the safety controls

| Control           | How to verify                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read-only Gmail   | Run `/summary-now`, then check Gmail: messages are still unread and unchanged.                                                                                                                               |
| Multiple accounts | Link two Gmail accounts with different labels. The brief shows the source label for each item.                                                                                                               |
| Failed AI key     | Enter an invalid key in the modal. It must not be saved. Then enter a valid key and confirm success.                                                                                                         |
| Account purge     | Note an account ID from `/accounts`, run `/disconnect account_id:<id>`, then `/accounts` again. The account is gone.                                                                                         |
| Full deletion     | Run `/delete-my-data confirm:DELETE`. Your Gmail links, encrypted keys, schedule, and summary history are deleted. Briefs already in your Discord DM history remain — MailDM cannot delete Discord's copies. |
| Reauthorization   | Remove MailDM at `myaccount.google.com/permissions`, then run a brief. MailDM should ask you to `/reauthorize account_id:<id>`. In Testing mode this also happens on its own after about 7 days.             |
| Secret hygiene    | Read the server logs after testing. Status codes and safe error labels are fine. An OAuth token, AI key, or raw email body in logs is a bug — report it (see [SECURITY.md](./SECURITY.md)).                  |

## 8. Hosting notes

- **Always warm.** Any scale-to-zero or sleep setting breaks Discord's 3-second rule and can miss the daily run. Keep at least one instance running.
- **One scheduler.** Daily delivery runs inside the MailDM process from the schedules in the database. Run one instance, or make sure your setup cannot double-send. A missed run should catch up on the next check, not silently stop.
- **Back up the database and the encryption key together.** A database backup without `CREDENTIAL_ENCRYPTION_KEY` cannot read stored tokens. The key without the database is useless. Store both, separately and privately.
- **Rotate what leaks.** Bot token: reset in the Discord portal, update env, restart. Google client secret: rotate in Google Cloud, update env, restart. AI keys: users re-run `/set-ai-key`. Encryption key: do not just change it — that bricks stored credentials; it needs a planned re-encryption.
- **Domain changes are breaking changes.** If the domain changes, update the Discord Interactions Endpoint URL, the Google redirect URI, and `GOOGLE_REDIRECT_URI` together, then re-test `/connect`.

## 9. Before inviting more users

- Named testers only, until Google verification is complete. See [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).
- Keep `/`, `/privacy`, `/terms`, and the readiness page live on the same domain you will verify.
- Tell users the truth up front: read-only scope, Testing-mode weekly re-consent (if that is your path), bring-your-own AI key and its cost, brief text kept 30 days, and that Discord and their AI provider can see what passes through them.

## Troubleshooting

Start with [docs/FAILURE-MODES.md](./docs/FAILURE-MODES.md). It lists what each failure looks like, what causes it, and what to do — including missing slash commands, "application did not respond", weekly reauthorization, blocked DMs, and a brief that never arrives.
