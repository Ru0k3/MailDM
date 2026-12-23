# MailDM TODO

Open work only. Finished work belongs in [CHANGELOG.md](./CHANGELOG.md), not here.
Keep this list honest: if an item is done, delete it and add a changelog line.

## Launch decisions (operator)

- [ ] Choose the Google path for the live instance: Personal (solo), External Testing (named testers, 7-day re-consent), External production under the personal-use exception, or verified public. See [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).
- [ ] Pick the always-on host and the stable custom domain. Verify the domain in Google Search Console before any verification submission.
- [ ] Publish a real support contact on the privacy page. "DM the bot" is not enough for Google verification or for deletion requests from users who lost Discord access.
- [ ] Set the GitHub repository description and topics (draft in [docs/share-kit.md](./docs/share-kit.md)).
- [ ] Decide the first testers by name. Do not invite public users before Google verification.

## Google verification (only if going public)

- [ ] Separate production Google Cloud project (testing stays on its own project).
- [ ] Brand verification: name, logo, support email, homepage/privacy/terms on the verified domain.
- [ ] Restricted-scope justification, including why `gmail.metadata` is not enough.
- [ ] Unlisted English demo video (outline in [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md)).
- [ ] Budget and schedule the annual CASA security assessment.

## Product

- [ ] Review the recommended model list in `server/maildmConfig.ts` against provider deprecation pages on a set cadence, and migrate stored user choices when a model is retired. A retired model must never retry forever on a user's key.
- [ ] Decide the unread-backlog story: bounded newest-first fetch means old unread mail can starve or look like today's news. Bound the window or label backlog age in the brief.
- [ ] Decide whether `/summary-now` should ever allow a second brief the same day, and make the reply say what will happen either way.
- [ ] Outlook, Slack, and GitHub sources: not enabled. Each needs its own permission, privacy, and testing work before it is promised anywhere.
- [ ] Custom OpenAI-compatible provider: not enabled. Implement it fully or remove the type.

## Operations

- [ ] Confirm database backups and `CREDENTIAL_ENCRYPTION_KEY` backup are stored separately, and test a restore.
- [ ] Write the key-rotation runbook: bot token, Google client secret, user AI keys, and the planned re-encryption path for the credential encryption key.
- [ ] Watch delivery failures somewhere a human will see them: missed runs, blocked DMs, repeated provider errors, and reauthorization backlog.
- [ ] Keep an eye on Gmail and Discord quota/rate-limit behaviour as user count grows; stagger same-time deliveries before it bites.

## Docs

- [ ] After any command, provider, model, retention, or hosting change, update README, setup guide, architecture, and failure modes in the same pull request.
- [ ] Add real screenshots or a short demo only when they show the true current flow, including the named-tester limit. No mock numbers.
