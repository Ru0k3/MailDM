# Security Policy

MailDM handles Gmail refresh tokens, user AI provider keys, and the contents of people's unread mail. We take reports seriously and we would rather hear about a problem early.

## Reporting a vulnerability

Please report privately first. Do not open a public issue with exploit detail, and do not test against mailboxes, Discord accounts, or deployments you do not own.

- Use GitHub's private vulnerability reporting for this repository if it is enabled (**Security → Report a vulnerability**).
- If that is not available, contact the repository owner privately through GitHub and ask for a private channel before sending details.

Include, as far as you can:

- What the issue is and which part it affects (Discord interactions, Gmail OAuth, credential storage, scheduling/delivery, web pages, dependencies).
- Steps to reproduce on your own test instance, with test accounts only.
- What an attacker gains, and what access they need first.
- Any logs or proof, with secrets, tokens, email bodies, and personal data removed.

We will confirm receipt, work on a fix, and credit you in the changelog if you want credit. Please give us a reasonable window to fix and release before publishing details.

## What is in scope

- Forging or replaying Discord interactions; bypassing the DM-only gate.
- Linking a Gmail account to the wrong Discord user; OAuth state, redirect, or granted-scope flaws.
- Reading, decrypting, transplanting, or leaking stored Gmail tokens or AI keys.
- Cross-user access: reading another user's accounts, briefs, schedule, or feedback.
- Email prompt injection that escapes the brief: live mentions, phishing links rendered as trusted, provenance faked to another account/sender, or instructions in mail causing actions.
- Deletion or revocation that claims success while data or Google grants remain.
- Secrets or email bodies appearing in logs, errors, audit records, or API responses.
- Denial of service or cost abuse: unbounded retries, unthrottled expensive commands, quota burning.

## What is out of scope

- Discord's platform seeing DM/modal content, and the chosen AI provider seeing bounded mail text. Both are disclosed design facts, documented in the README. A report that they exist is not a vulnerability; a report that MailDM sends them _more_ than documented is.
- Google Testing-mode 7-day authorization expiry, the unverified-app warning, and the 100-user cap. Those are Google rules, documented in [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).
- The brief being wrong: a missed item, a promoted newsletter, a misread deadline. That is a quality issue — open a normal issue. It becomes a security issue only if mail content can steer the brief to harm someone (see prompt injection above).
- Social engineering of the operator, or attacks that need the operator's own credentials, encryption key, or database write access as a starting point. Tell us anyway if the blast radius can be reduced.

## Operator responsibilities

Self-hosting means you hold other people's tokens. At minimum:

- Keep `CREDENTIAL_ENCRYPTION_KEY`, `DISCORD_BOT_TOKEN`, `GOOGLE_CLIENT_SECRET`, and `DATABASE_URL` only in host env settings or a private `.env`. Back up the database and encryption key separately.
- Use TLS for the public domain and for any non-local database connection.
- Keep the host always-on, patched, and single-instance unless double-send safety is proven.
- Rotate a leaked bot token or client secret immediately (Discord portal / Google Cloud, update env, restart). Tell affected users to re-run `/set-ai-key` if their keys may have leaked.
- Only invite named testers until Google verification is complete. Do not promise public access you cannot legally offer under Google's restricted-scope rules.

## Supported versions

MailDM is pre-1.0 in spirit even where version numbers say otherwise. Security fixes land on the main branch; there are no maintained release branches yet. Run a recent main and update promptly.
