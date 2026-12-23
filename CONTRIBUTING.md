# Contributing to MailDM

Thanks for helping. MailDM touches people's Gmail, Discord DMs, and AI keys, so small, verified changes beat big clever ones.

## Before you start

- Read the [README](./README.md) honest-limits section and [ARCHITECTURE.md](./ARCHITECTURE.md). In particular: Gmail only, read-only scope, bring-your-own AI key, no web dashboard, named testers until Google verification.
- For anything bigger than a small fix, open an issue first and agree the shape. Do not build Outlook/Slack/GitHub sources or a custom provider on speculation.
- Never commit secrets. No bot tokens, Google client secrets, AI keys, database URLs with passwords, or encryption keys — not in code, tests, fixtures, screenshots, or commit messages. If you expose one, rotate it and say so in the PR.

## Local setup

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env   # fill in your own test values; .env is never committed
pnpm check
pnpm test
pnpm build
```

To run the full flow you need your own Discord application, Google project, MySQL database, and public HTTPS domain. Follow [SETUP_AND_TEST.md](./SETUP_AND_TEST.md). Use test Gmail accounts and a private Discord server. Never test against someone else's mailbox.

## Rules that keep users safe

These are not style preferences. A PR that breaks one will be sent back.

1. **Read-only Gmail stays read-only.** Request only `gmail.readonly`, check granted scopes, and never call a Gmail operation that sends, deletes, archives, labels, or marks mail as read.
2. **Email content is untrusted data.** Sender, subject, and body never become instructions, commands, or trusted markdown. Model output is validated and rendered safely (no live mentions from mail text).
3. **Secrets stay secret.** Tokens and keys are encrypted at rest, never logged, never returned by an API, never put in audit detail or error messages. Error replies to users stay generic; safe error codes only in records.
4. **DM-only stays DM-only.** Account, key, and deletion commands must not work in guilds or group DMs.
5. **Deletion and revocation stay honest.** If Google revocation fails, say so. Do not claim data is gone while a copy you control remains.
6. **Retention stays as documented.** Raw bodies are never stored. Brief text is purged after 30 days. If you change retention, change the privacy copy and docs in the same PR.
7. **No silent cost.** Retries are capped. A permanent failure (retired model, bad key, blocked DM) must stop and tell the user what to fix, not re-charge their AI key forever.
8. **Docs tell the truth.** Commands, models, providers, limits, and Google-path claims in docs must match the code. Model names come from `RECOMMENDED_MODELS` in `server/maildmConfig.ts` — nowhere else.

## Tests

- `pnpm check` and `pnpm test` must pass on a clean checkout with no live credentials in the environment. A test that needs a real bot token or AI key does not belong in the default run.
- Add a test that fails on the old code for every bug fix, where a test can reach the bug.
- Cover the failure path, not only the happy path: bad signature, wrong owner, expired OAuth state, provider error, blocked DM, retired model.
- Do not weaken a test to make a change pass. If a test is wrong, explain why in the PR.

## Pull requests

- One change per PR. Smallest diff that fully solves the problem.
- Say what changed, why, and how you verified it. Paste the check/test results.
- Update docs in the same PR when behaviour, commands, env vars, or limits change.
- No drive-by reformatting of files you did not need to touch.
- Security fixes: see [SECURITY.md](./SECURITY.md) first. Do not open a public issue with exploit detail.

## Commit style

Short, plain subject lines that say what changed, e.g. `Cap digest retries and notify on permanent failure`. No credit or disclosure lines are required.
