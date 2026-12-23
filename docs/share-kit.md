# Share Kit (Draft — Nothing Posted)

Draft launch copy for MailDM. **Nothing in this file has been posted.** Review, edit in your own words, and post only what is true on the day you post it.

Honesty rules for every draft below:

- Say **named testers / private beta** until Google verification is complete. Do not invite public Gmail sign-ups you cannot accept.
- Say **bring your own AI key**. Do not imply free AI.
- Say **read-only Gmail**. Do not imply MailDM can reply, archive, or clean an inbox.
- No invented numbers: no user counts, no "saves X hours", no accuracy percentage, no cost-per-brief figure you have not measured on your own key.
- Model names only from `RECOMMENDED_MODELS` in `server/maildmConfig.ts`, checked the same day. Providers retire models.
- Show the real flow. A sample brief must be labelled a sample.

## Suggested GitHub repository description

```text
Your unread Gmail as one short Discord DM every morning. Read-only, bring your own AI key, self-hosted.
```

## Suggested GitHub topics

```text
gmail, discord-bot, email-summary, ai, self-hosted, typescript, nodejs, oauth2, productivity
```

## One-line pitch

```text
MailDM sends your unread Gmail as one short Discord DM every morning — read-only, with your own AI key.
```

## Short post (X / LinkedIn / Discord announcement)

```text
I kept opening Gmail first thing and scanning many unread mails to find the 2 that mattered.

So I built MailDM: it reads unread Gmail (read-only — it never sends, deletes, or marks anything read) and sends one short brief as a Discord DM at the time I pick.

- Multiple Gmail accounts, each item labelled by account
- Bring your own AI key (OpenAI / Anthropic / NVIDIA)
- Quiet days just say: "No important unread mail today"
- Self-hosted, MIT licensed

Honest status: private beta with named testers. Gmail access uses a restricted Google scope, so public sign-up needs Google verification + an annual security assessment. That work is planned, not done.

Repo: https://github.com/Ru0k3/MailDM
```

## Reel / short video script (30–45 seconds)

Shoot the real bot. Label the sample as a sample on screen.

| Time   | On screen                                                          | Say / caption                                                                                  |
| ------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 0–3s   | Gmail inbox, many unread                                           | "Every morning: many unread mails. Which ones matter?"                                         |
| 3–8s   | Discord DM with the brief                                          | "MailDM puts the answer in Discord, where I already am."                                       |
| 8–15s  | `/sample` in DM, "sample brief" caption                            | "This is the sample brief. No Gmail connected yet."                                            |
| 15–23s | `/connect`, Google consent screen, read-only scope zoom            | "Connect Gmail read-only. It cannot send, delete, or mark mail read."                          |
| 23–31s | `/set-ai-provider`, `/set-ai-key` modal (key blurred), `/set-time` | "Bring your own AI key. Pick your time and timezone."                                          |
| 31–40s | Real brief DM, Helpful / Not helpful buttons                       | "One DM. What matters, why, and from which account."                                           |
| 40–45s | Repo page                                                          | "Self-hosted and open source. Private beta for now — public launch needs Google verification." |

Do not show: a real API key, a real OAuth link, real email bodies, or another person's mail.

## Carousel (5 slides)

1. **The problem** — "many unread mails. 2 matter. Gmail makes you scan all 40."
2. **The brief** — screenshot of a labelled sample brief. Caption: "One Discord DM at your time. Sample shown."
3. **Read-only** — "`gmail.readonly` only. No sending. No deleting. No marking read. Unread mail in, brief out."
4. **Your key, your control** — "Bring your own OpenAI / Anthropic / NVIDIA key. Tokens and keys encrypted. Brief text kept 30 days, then purged. Delete everything from Discord."
5. **Honest status** — "Private beta, named testers. Public launch needs Google restricted-scope verification + annual CASA assessment. Self-host it today: github.com/Ru0k3/MailDM"

## Captions

Short:

```text
Unread Gmail in. One Discord DM out. Read-only, your own AI key, self-hosted. Private beta for now.
```

With the limit stated:

```text
MailDM: your unread Gmail as a daily Discord brief. Read-only scope, bring your own AI key, brief text purged after 30 days. Named testers only until Google verification is done — no fake public launch.
```

For a technical audience:

```text
Discord HTTP interactions (Ed25519-verified), Google OAuth with a single restricted scope (gmail.readonly), encrypted refresh tokens + BYO AI keys (AES-256-GCM), in-process timezone-aware scheduler, MySQL. The hard part is not the code — it is Google's restricted-scope verification and annual CASA assessment for public launch.
```

## FAQ answers for comments

**Is it free?**
The code is MIT and self-hosted. You pay for your host and your own AI provider usage. There is no hosted free tier to promise.

**Can anyone sign up?**
Not yet. Gmail access is a restricted Google scope. Until verification and the annual security assessment are done, it is named testers only. You can self-host your own instance today.

**Does it read all my mail?**
The Google scope can read all mail; MailDM queries unread mail only and never changes mail state. Bounded unread text goes to the AI provider you pick, with your key. Raw bodies are not stored; brief text is kept 30 days, then purged.

**Why Discord?**
That is where the brief gets read. Setup, schedule, and deletion all happen in DM commands. No new dashboard to check.

**What if it misses something important?**
It can. It is a brief, not proof. Check Gmail before acting on anything important, and use the Not helpful button so misses are visible.

## Before posting checklist

- [ ] The instance in the screenshot/video is the current build, and the sample is labelled a sample.
- [ ] No secret, OAuth link, real key, or real email body is visible in any frame.
- [ ] Beta/tester limit and bring-your-own-key are stated in the post itself, not only in replies.
- [ ] Repo description and topics are set, README links work, and the repo is in the state the post claims.
- [ ] You have time to answer comments honestly, including "when public?" — answer: after Google verification + CASA, no date promised.

Honesty line for every post: while Google is in testing mode, Gmail access expires every 7 days and testers must reconnect weekly. Say this in the post, not after signup.
