# Failure Modes: What Broke, Why, and What to Do

Find your symptom. Each entry says what you see, the likely cause, and the fix. User fixes are things any user can do in Discord. Operator fixes need server/host access.

First, three facts that explain half of all reports:

1. **Google Testing mode disconnects every Gmail account after 7 days.** That is Google's rule. See "It worked last week".
2. **Nothing delivers until setup is complete:** Gmail connected + AI provider + model + key + `/set-time`. There is no default schedule.
3. **The host must stay awake.** Discord needs a reply within 3 seconds. A sleeping server looks like a broken bot.

---

## Commands do not appear in Discord

**You see:** typing `/` in a DM with the bot shows no MailDM commands.

**Likely causes:** commands never registered (wrong `DISCORD_APPLICATION_ID` or `DISCORD_BOT_TOKEN`), the bot is not installed where you are looking, or registration failed at startup and only a log line says so.

**Fix (operator):** check server logs for the command-registration result. Confirm the application ID and bot token in env, restart, then check again in a DM. Confirm the app was installed with the `bot` and `applications.commands` scopes into a server you share with the bot.

## Discord rejects the Interactions Endpoint URL

**You see:** saving `https://<domain>/api/discord/interactions` in the Developer Portal fails validation.

**Likely causes:** server not reachable over public HTTPS, wrong domain, or wrong `DISCORD_PUBLIC_KEY` (signature check fails, so the validation ping gets `401`).

**Fix (operator):** load `https://<domain>/` from outside your network. Re-copy the Public Key from General Information into env, restart, save the endpoint again. Also check the server clock is in sync — signature freshness depends on it, and a skewed clock can get the endpoint removed by Discord's routine checks.

## "The application did not respond"

**You see:** Discord shows an interaction failure, sometimes while the action still happened.

**Likely causes:** the server was asleep or cold-starting, the database or a provider was slow, and the 3-second initial-response window closed. Retrying can run the action twice, so check state before repeating setup commands.

**Fix:** run `/settings` or `/accounts` to see what actually saved. **Operator:** move to an always-warm instance; a scale-to-zero tier cannot serve Discord interactions. Check database and provider latency in logs.

## Commands refuse to run in a server channel

**You see:** a private message telling you to continue in DM.

**Cause:** that is the design. Account, key, schedule, and deletion commands are DM-only so account emails, Google links, and key entry never appear in a guild or group DM.

**Fix:** open a direct message with the MailDM bot and run the command there. You must share a server with the bot (or have the app installed) and allow DMs.

## The bot cannot DM me / brief never arrives, no error

**You see:** setup seemed fine, but no daily DM. Or `/summary-now` says it delivered and nothing appears.

**Likely causes:** you blocked the bot, closed DMs from server members, left the shared server, or the host was down at delivery time.

**Fix (user):** unblock the bot, allow direct messages from server members, rejoin the shared server if needed, then run `/summary-now`. **Operator:** check delivery logs for a Discord `403` (blocked/closed DMs is terminal until the user re-engages — retrying does not help), host uptime at the scheduled time, and that exactly one instance is running the scheduler.

## Google says "app not verified" or blocks consent

**You see:** an unverified-app warning, or consent refused for an account.

**Likely causes:** the Google project is External and unverified (warning is expected), or the Gmail address is not a named test user in Testing mode (consent refused), or the project is Personal and the account is not the project creator.

**Fix (operator):** match the account to the chosen path in [GOOGLE_VERIFICATION.md](../GOOGLE_VERIFICATION.md). Add the exact Gmail address as a test user for Testing. Do not tell users to click through warnings you have not explained to them first.

## It worked last week, now it asks to reauthorize

**You see:** briefs stop; MailDM asks for `/reauthorize account_id:<id>` about a week after connecting.

**Cause:** Google Testing mode. Authorizations expire **7 days from consent**, refresh token included. Every connected account, every week, until the project leaves Testing.

**Fix (user):** run `/reauthorize account_id:<id>` and consent again with the same Google account. **Operator:** pick a real path — Personal for solo use, External production for a few known users, or verified public. Staying in Testing is the worst option for a daily product. See [GOOGLE_VERIFICATION.md](../GOOGLE_VERIFICATION.md).

## Reauthorize linked the wrong account

**You see:** after reauthorizing, `/accounts` shows a new account or a duplicate label, and the old one still needs reauthorization.

**Cause:** consent was completed with a different Google account than the one being repaired (easy with several Google sessions in one browser).

**Fix (user):** check `/accounts`. Disconnect the wrong entry with `/disconnect account_id:<id>`. Run `/reauthorize` again for the original account and pick that exact Google account on the consent screen.

## The Google link expired or was already used

**You see:** the connect link fails, or the result page says the link is invalid.

**Cause:** links live 15 minutes and work once. A failed or denied consent can burn the link.

**Fix (user):** run `/connect provider:gmail label:<label>` again for a fresh link and finish consent promptly, in a normal browser (not an embedded webview). Never share the link: whoever opens it links their Gmail to your Discord account.

## AI key will not save

**You see:** the modal says the key could not be validated and was not saved.

**Likely causes:** wrong provider selected for that key, a revoked/typo'd key, provider outage or rate limit during the check, or a key with no billing/model access. Validation proves the key authenticates; it does not prove model access, quota, or billing, so a key can save and still fail at brief time.

**Fix (user):** confirm `/settings` shows the provider the key belongs to. Create a fresh key in that provider's console, check billing is active, and retry `/set-ai-key`. If the provider is having an outage, wait and retry — a transient failure is not a bad key.

## Brief fails every day / provider error

**You see:** no brief, or a message telling you to check your AI key, every run.

**Likely causes:** retired model (providers shut old models down), key out of quota or billing stopped, model not available to your key, or provider outage. A permanent failure must stop retrying and tell you; if it charges your key repeatedly, that is a bug — report it.

**Fix (user):** run `/set-model` and pick a current choice, confirm billing/quota with the provider, re-enter the key with `/set-ai-key` if needed, then `/summary-now`. **Operator:** check `RECOMMENDED_MODELS` in `server/maildmConfig.ts` against provider deprecation pages and migrate stored user choices. Never leave a retired model as a default or a stored choice.

## "No important unread mail today" but I have unread mail

**You see:** the exact no-mail message while Gmail shows unread messages.

**Likely causes:** the unread mail is routine (newsletters, notifications) and the brief filtered it out; it was already briefed before and dedupe suppressed a repeat; it is older than the bounded newest-first fetch window; setup is incomplete (no account or no key can look like no mail if misreported — check `/settings`); or the account needs reauthorization.

**Fix (user):** check `/accounts` and `/settings` first. Mark a test mail unread and run `/summary-now` — note one brief per day is the design, so a same-day repeat may not re-brief the same mail. If important mail keeps being filtered out, use the Not helpful button and report an example (subject/sender only, no body) to the operator.

## The brief is wrong, or mail seems to be steering it

**You see:** a missed deadline, a promoted phishing-looking item, a wrong sender/account label, or text that looks like a fake system notice.

**Cause:** the model can be wrong, and email content is attacker-controlled. MailDM treats mail as untrusted data, validates output, and renders it without live mentions — but no filter is perfect, and a brief is a summary, not proof.

**Fix (user):** do not click links from a brief you did not expect; open Gmail directly. Use Not helpful. Report suspected injection (fake notices, mention attempts, wrong attribution) to the operator with the sender and subject. **Operator:** treat it as a security report; see [SECURITY.md](../SECURITY.md).

## Duplicate briefs, or a brief at the wrong time

**You see:** two DMs for one day, a brief hours early/late, or a missing day after a timezone change.

**Likely causes:** two server instances running the scheduler, a retry after a send that was not recorded, a wrong IANA timezone name or a fixed offset instead of a timezone, daylight-saving edge (a local time that does not exist that day, or happens twice), or the host clock/timezone being wrong.

**Fix (user):** check `/settings` for time and timezone; use an exact IANA name like `Asia/Kolkata`. **Operator:** run one instance, check host clock sync, and inspect job records for the user/local date before changing anything. One brief per user per local day is the invariant to restore.

## Status page says ready, but nothing works

**You see:** the web status page looks green while commands or delivery fail.

**Cause:** the status page is a setup checklist (are the config values present), not a live health proof. It cannot prove the database answers, Discord registration succeeded, Google consent works, or the scheduler fired.

**Fix (operator):** prove each leg directly: load `/`, see slash commands in a bot DM, complete `/connect`, run `/summary-now`, and check logs. Trust the DM test over the status page.

## Database or encryption-key loss

**You see:** every account needs reconnecting, keys fail, or the app cannot read stored credentials after a restore or env change.

**Cause:** `CREDENTIAL_ENCRYPTION_KEY` was lost, changed, or does not match the database backup. Stored tokens and keys are encrypted with that key; without it they are unreadable by design.

**Fix (operator):** restore the matching key from backup and restart. If the key is truly gone, there is no recovery: users must `/connect` again and re-enter AI keys. Then fix the backup process — database and key backed up together, stored separately.

## Secret leaked

**You see:** a bot token, client secret, AI key, or database password in a chat, commit, screenshot, or log.

**Fix (operator):** rotate first, investigate second. Bot token: reset in the Discord portal, update env, restart. Google client secret: rotate in Google Cloud, update env, restart. User AI key: tell the user to revoke it at the provider and re-run `/set-ai-key`. Check logs and git history for copies. Report under [SECURITY.md](../SECURITY.md) if users may be affected.
