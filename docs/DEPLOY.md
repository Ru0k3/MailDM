# Deploying MailDM

MailDM is one long-lived Node 24 process plus a MySQL 8 database. That is
the whole shape. Every host below runs the same `Dockerfile`; only the
database location and the amount of ops work change.

## Read this first: four rules that decide every host choice

1. **Always-on, no sleeping.** Discord requires an initial interaction
   response within 3 seconds. Any tier that spins down when idle or
   scales to zero will fail cold slash commands. Free web tiers that
   sleep are not usable, however attractive they look.
2. **Exactly one app instance.** The daily-digest scheduler runs inside
   the app process and scans the database for due schedules. Two
   instances means two schedulers. Keep replicas/machines at 1 until the
   scheduler is moved out of the process.
3. **MySQL only.** The schema and driver are MySQL (`drizzle` dialect
   `mysql`, `mysql2`). A host whose managed database is Postgres
   (Render, Fly) needs an external MySQL, or a self-run MySQL you back
   up yourself. There is no Postgres mode to switch on.
4. **Domain first, then secrets.** Discord's Interactions Endpoint URL
   and Google's OAuth redirect must match your final HTTPS domain
   exactly. Pick the domain before creating Discord/Google values, or
   you will redo them.

Deploy-ready code checks (verify before blaming the host): the server
exposes a real `GET /healthz` registered before the SPA fallback (without
it, the fallback returns `index.html` with HTTP 200 for any path and
health checks pass on a broken server), binds exactly the assigned
`PORT` in production, handles `SIGTERM` for graceful shutdown, and runs
the scheduler in-process with no external scheduler dependency. The status
page (`/api/maildm/status`) is a setup checklist, not a health probe —
never point a platform health check at it.

## Decide interactively: one question at a time

If you are an agent deploying this with the owner, do not dump a form.
Ask **one** question, wait for the answer, record it, then ask the next.
Each question has a default so "you decide" is always a valid answer.

1. **Where should it run?**
   - Railway — least work: MySQL in the same project, pre-deploy
     migrations, health checks. Default.
   - A VPS / Oracle Always Free VM with Docker Compose — cheapest
     control, most ops: you own TLS, updates, backups.
   - Coolify on a VPS/Oracle VM — PaaS feel on your own server:
     domains, HTTPS, one-click MySQL with scheduled backups.
   - Render (paid always-on) or Fly — fine, but both need external
     MySQL, so there are two providers to manage.
2. **Which domain?** A platform subdomain is fine to start; a custom
   domain is needed before Google OAuth verification and looks right on
   the privacy/terms pages. Default: platform subdomain first, custom
   domain before inviting real users. Changing later means updating
   Discord + Google + `GOOGLE_REDIRECT_URI` together.
3. **Where does MySQL live?** Same provider as the app (Railway,
   Coolify, compose) is the default. External managed MySQL only if the
   app host has none (Render, Fly) or you want backups handled for you.
4. **Who takes backups, and how often?** Default: daily `mysqldump`
   (or the provider's scheduled backup) kept off the same machine.
   "The volume persists" is not a backup.
5. **Which region?** Nearest to most users; the database and app must
   be in the same region. Default: the provider region closest to the
   owner.
6. **What monthly budget ceiling?** No prices are quoted in this doc
   (they change); check the provider's pricing page on the day you
   choose and confirm the always-on instance + MySQL fit the ceiling.
   If the ceiling is zero, the only honest options are Oracle Always
   Free (account permitting) or a machine you already own — sleeping
   free tiers break Discord.

## Hosting comparison (checked 24 Dec 2026, official docs, no prices)

| Host                           | Fit                         | Why / watch-outs                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Railway**                    | Best PaaS fit               | MySQL template in-project; reference its URL as `DATABASE_URL`. Pre-deploy command + health check path in `railway.json`. Do not enable serverless sleeping.                                                                                                                                                                                             |
| **Render**                     | Fits with external MySQL    | `render.yaml` blueprint, pre-deploy migrations, health check path. Managed DB is Postgres only. Free web tier spins down after ~15 min idle — unusable for Discord; paid always-on instance required.                                                                                                                                                    |
| **Fly.io**                     | Fits with external MySQL    | `fly.toml` pins `min_machines_running = 1` and auto-stop off; `release_command` runs migrations before traffic moves. Managed DB is Postgres; MySQL is external or self-run. No built-in cron (not needed: scheduler is in-process).                                                                                                                     |
| **Oracle Cloud Always Free**   | Fits, most ops work         | Always Free Ampere A1 VM (home region only; idle instances may be reclaimed) running `docker-compose.yml`, plus either MySQL in compose or the Always Free MySQL HeatWave DB system (one per tenancy, home region, limited backups, no HA/SLA). You own TLS/domain, patching, backups. Confirm the account can actually provision before planning on it. |
| **Coolify (self-host)**        | Fits on any VPS/Oracle VM   | Open-source PaaS on your server: deploy this repo's Dockerfile or Compose, one-click MySQL with scheduled backups, domains/HTTPS, health checks. You operate the underlying server.                                                                                                                                                                      |
| **Plain VPS + Docker Compose** | Fits, simplest mental model | `docker-compose.yml` (app + MySQL 8) behind Caddy/nginx for auto-TLS. Migrations run as the one-shot `migrate` service. You own backups/patching/monitoring.                                                                                                                                                                                             |

Not a fit: serverless/static hosts (Vercel/Netlify functions) — a
long-lived Express process with a raw-body Discord endpoint and an
in-process scheduler does not map onto them; and any scale-to-zero tier
(rule 1).

## Environment variables

Copy `.env.example` and fill it in; it documents every variable, where
to get it, and which ones are compose-only or legacy platform leftovers.
The short list a production deploy needs:

| Variable                                                            | Notes                                                                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                      | MySQL 8 URL. Required; without it the server boots but every command fails.                                         |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_BOT_TOKEN` | Discord Developer Portal.                                                                                           |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`   | Google Cloud OAuth web client; redirect = `https://<domain>/api/auth/google/callback`, exact match.                 |
| `CREDENTIAL_ENCRYPTION_KEY`                                         | `openssl rand -base64 32`. Back it up; never change it after users connect or stored credentials become unreadable. |
| `NODE_ENV=production`                                               | Set by the image; set explicitly on a PaaS.                                                                         |
| `PORT`                                                              | Assigned by the platform. Do not set it there; 3000 locally.                                                        |

User AI keys are not environment variables: each user supplies their
own key in Discord and it is stored encrypted.

## Migrations: the one safe command

Apply committed migrations only:

```sh
./node_modules/.bin/drizzle-kit migrate
```

(`pnpm db:migrate` wraps exactly this; the platform configs call the
binary directly because the runtime image has no pnpm.) Never run
`pnpm db:push` against production: it first _generates_
migrations from schema drift in the deploy environment, then applies
them — the wrong tool for a release step. Generate migrations locally,
review the SQL, commit it, and let the release step apply it. Take a
database backup before any migration that drops or rewrites data.
`drizzle-kit` is a devDependency, which is why the runtime image keeps
the full `node_modules`: the migrate step runs inside the same image on
every host below.

## Option A: Docker Compose (VPS, Oracle VM, local trial)

Prerequisites: Docker with the Compose plugin, a domain pointing at the
machine if this is public.

```sh
cp .env.example .env   # fill every value; compose refuses empty passwords
docker compose up -d --build
docker compose logs -f app
curl -fsS http://localhost:3000/healthz
```

Compose enforces the order: MySQL healthy → `migrate` runs once and
exits 0 → app starts. MySQL is not published to the host; only the app
reaches it. For a public deploy, put HTTPS in front (Caddy is two lines
and gets certificates automatically) and do not expose port 3000
directly:

```caddyfile
maildm.example.com {
    reverse_proxy localhost:3000
}
```

Then set Discord's Interactions Endpoint URL to
`https://maildm.example.com/api/discord/interactions` and
`GOOGLE_REDIRECT_URI` to
`https://maildm.example.com/api/auth/google/callback`, and restart the
app (`docker compose up -d app`). Updates: `git pull && docker compose
up -d --build` — migrations re-run via the `migrate` service; already
applied ones are skipped.

## Option B: Railway

1. New project → deploy from this GitHub repo. `railway.json` selects
   the Dockerfile, the pre-deploy migration, the `/healthz` health
   check, and one replica.
2. Add a MySQL database to the same project.
3. On the app service, set variables: `DATABASE_URL` as a reference to
   the MySQL service (`${{MySQL.MYSQL_URL}}` — use the exact service
   name), plus the Discord/Google/encryption variables from the table
   above and `NODE_ENV=production`. Do not set `PORT`.
4. Generate a public domain (or attach a custom one), then set the
   Discord endpoint and Google redirect against it and redeploy.
5. Confirm serverless/sleeping is off for the service.

## Option C: Render (paid always-on + external MySQL)

1. Provision an external MySQL 8 somewhere reachable and note its URL
   (including any TLS parameters the provider requires; test it with a
   migration before pointing production at it).
2. New → Blueprint → this repo. `render.yaml` creates one paid web
   service from the Dockerfile with pre-deploy migrations and the
   `/healthz` health check. Check current plan names/pricing; if the
   blueprint's plan is unavailable, pick the smallest always-on paid
   instance — never the free tier (it sleeps; rule 1).
3. Fill the `sync: false` variables in the dashboard, including
   `DATABASE_URL` from step 1. Do not set `PORT`.
4. Attach the domain, update Discord/Google, redeploy.

## Option D: Fly.io (external MySQL, one machine)

```sh
fly apps create <your-app-name>     # set `app` in fly.toml to match
fly secrets set DATABASE_URL='mysql://...' \
  DISCORD_APPLICATION_ID=... DISCORD_PUBLIC_KEY=... DISCORD_BOT_TOKEN=... \
  GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... \
  GOOGLE_REDIRECT_URI=https://<your-domain>/api/auth/google/callback \
  CREDENTIAL_ENCRYPTION_KEY=...
fly deploy                          # release_command migrates first
fly scale count 1                   # in-process scheduler: exactly one
curl -fsS https://<your-app>.fly.dev/healthz
```

`fly.toml` already disables auto-stop and sets
`min_machines_running = 1`. Do not "optimise" those away. MySQL must be
external (or a separate self-managed app + volume you back up).

## Option E: Oracle Always Free / Coolify

- **Oracle VM + Compose:** provision an Always Free Ampere A1 instance
  in your home region, install Docker, follow Option A. Open only
  80/443 in the security list; keep 3000 and 3306 closed to the
  internet. Note idle Always Free instances may be reclaimed — the
  always-on app normally keeps it busy, but keep backups off-box.
  Alternatively use the Always Free MySQL HeatWave DB system and set
  `DATABASE_URL` to it instead of the compose MySQL.
- **Coolify:** install Coolify on the VPS/Oracle VM, add this repo as a
  Dockerfile (or Compose) application, add a MySQL database resource
  with scheduled backups, set the environment variables, attach the
  domain (Coolify handles HTTPS), enable the `/healthz` health check,
  and add the migration command as a pre-deployment command if your
  Coolify version supports it — otherwise run
  `./node_modules/.bin/drizzle-kit migrate` once in the app container
  terminal after each deploy that adds migrations, before announcing
  the update.

## First-deploy verification (every host)

Do not call it deployed until all of these pass:

1. `curl -fsS https://<domain>/healthz` returns 200. (If it returns
   HTML, `/healthz` is missing and the SPA fallback is faking it.)
2. Logs show the server bound the platform-assigned port and Discord
   command registration succeeded. Registration is fire-and-forget at
   boot: a running server can still mean zero slash commands.
3. `https://<domain>/api/maildm/status` shows Discord and Google ready.
   Remember it is a checklist, not proof the database or scheduler work.
4. In Discord: `/help` and `/sample` answer, `/connect` completes the
   Google OAuth round-trip, `/set-time` saves, and a digest actually
   arrives at the set time (or test with a time a few minutes ahead).
5. Restart the app once and confirm it comes back healthy and the
   schedule survives — the scheduler must recover from the database,
   not from memory.

## Backups, rollback, and the encryption key

- Back up MySQL daily and keep a copy off the host (`mysqldump`, or the
  provider's scheduled backups on Railway/Coolify). Test a restore once
  before real users depend on it.
- Back up `CREDENTIAL_ENCRYPTION_KEY` separately from the database.
  Database without key = unreadable Gmail/AI credentials. Key without
  database = nothing. You need both, stored apart.
- Rollback: redeploy the previous image/commit. Migrations are
  forward-only; if a release added a destructive migration, rollback
  means restoring the pre-deploy backup, so take one before deploying
  schema changes.
- Rotating the Discord bot token or Google secret: update the host
  variable and restart; no code change. Rotating the encryption key is
  not a variable change — it requires re-encrypting stored credentials
  or asking every user to reconnect. Do not improvise it.

## Troubleshooting

| Symptom                                                   | Likely cause                                                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slash commands time out in Discord, site loads fine after | Instance slept / scaled to zero (rule 1), or health check passing on the SPA fallback while the API is down.                                         |
| Server "running" in logs but platform health checks fail  | App bound a different port than assigned `PORT`, or `/healthz` route missing.                                                                        |
| Every command errors, pages load                          | `DATABASE_URL` unset/wrong, or migrations never ran. Check the release/migrate step output first.                                                    |
| `/set-time` saves but no digest arrives                   | Scheduler not running (old external-heartbeat build?), app restarted and never recovered, or two instances racing. Check logs around the due time.   |
| Google OAuth `redirect_uri_mismatch`                      | `GOOGLE_REDIRECT_URI` and the Google client's authorized URI differ — scheme, domain, or path. They must be byte-identical.                          |
| Discord rejects the interactions endpoint                 | Wrong URL (must be `https://<domain>/api/discord/interactions`), bad `DISCORD_PUBLIC_KEY`, or the app was asleep during Discord's verification ping. |
| Stored credentials unreadable after a move                | `CREDENTIAL_ENCRYPTION_KEY` differs from the one that encrypted them. Restore the original key.                                                      |
| Duplicate digests                                         | More than one app instance running (rule 2). Scale back to 1.                                                                                        |

## Sources (official docs, checked 24 Dec 2026)

- Discord interactions, 3-second initial response:
  https://docs.discord.com/developers/interactions/receiving-and-responding
- Railway MySQL: https://docs.railway.com/databases/mysql ·
  Cron/pre-deploy/health checks: https://docs.railway.com/databases
- Render FAQ (free spin-down, Postgres-only managed DB):
  https://render.com/docs/faq · Cron jobs:
  https://render.com/docs/cronjobs
- Fly.io app configuration (`release_command`, auto-stop, checks):
  https://docs.fly.io/reference/configuration
- Oracle Always Free resources:
  https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm ·
  MySQL HeatWave Always Free:
  https://docs.oracle.com/en-us/iaas/mysql-database/doc/features-mysql-heatwave-service.html
- Coolify databases/backups: https://coolify.io/docs/databases ·
  Scheduled tasks:
  https://coolify.io/docs/applications/operations/scheduled-tasks

Oracle note: open 80/443 in both the VCN security list and the host firewall (Oracle images ship restrictive iptables rules); install Caddy for HTTPS and point DNS at the VM before first deploy. Keep port 3000 closed publicly; compose binds it to 127.0.0.1 only.
