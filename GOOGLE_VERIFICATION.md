# Google OAuth: Paths, Limits, and Verification

MailDM requests one Google scope:

```text
https://www.googleapis.com/auth/gmail.readonly
```

That scope is **restricted**. This page explains the four paths, what each one costs you, and what public launch really needs. Read it before you promise anyone access.

Two truths first:

1. The scope can read **all** mail and settings. MailDM chooses to query unread mail only (`is:unread`). Do not tell users or reviewers that Google limits MailDM to unread mail. It does not.
2. MailDM stores restricted-scope data on a server (encrypted refresh tokens, brief text for 30 days) and transmits bounded mail text to the user's chosen AI provider. That is exactly the shape that triggers Google's security assessment for public apps.

## Choose your path

| Path                                    | Who can connect                                  | Warning screen      | Token lifetime                                                         | Verification                                                   |
| --------------------------------------- | ------------------------------------------------ | ------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Personal** user type                  | Only the Google account that created the project | No                  | Normal                                                                 | None. No user cap, no 7-day expiry.                            |
| **External, Testing**                   | Named test users only, up to 100                 | Yes, unverified app | **Authorization expires 7 days after consent**, refresh token included | None while testing                                             |
| **External, In production, unverified** | Any Google account                               | Yes, unverified app | Normal                                                                 | None, but only fits a real exception (below)                   |
| **External, In production, verified**   | The public                                       | No                  | Normal                                                                 | Brand + restricted-scope verification + annual CASA assessment |

### Personal — just you

Best path for solo use with one Gmail account. No verification, no CASA, no weekly re-consent.

Costs: only the creator's Google account can ever connect, so multi-account and second users are impossible on that project. The choice is one-time and irreversible: a Personal project cannot become External, and an External project cannot become Personal. A later public launch needs a fresh External project and fresh consents.

### External, Testing — a short test, not a daily product

Named test users only. Everyone sees the unverified-app warning. And the part that bites: **authorizations expire seven days from consent, including the offline refresh token.** The only exception is apps asking solely for name/email/profile scopes; `gmail.readonly` is not in that set.

So in Testing mode, every connected account breaks about once a week until the user re-consents with `/reauthorize`. Say this to testers before they connect, not after the first missed brief.

### External, In production, unverified — a few people you know

Publishing to production ends the 7-day expiry. Users still see the unverified warning for a restricted scope, and the project gets a **100-new-user lifetime cap** for unapproved restricted scopes. That cap cannot be reset or changed.

This fits only where a Google exception genuinely applies — for example personal use: only you, or a few users all known to you personally (policy text: not shared, or fewer than 100 people all known personally). Other exceptions include development/testing/staging, service-owned data only, and internal Workspace use. If none of those describe you, this is not a launch path; it is a cap you burn into the project.

### Public — verification plus annual assessment

For a public app using a restricted scope through a server, Google requires:

1. **Brand verification** — app name, logo, support email, developer contact. Typically a few business days, and it comes first.
2. **Restricted-scope verification** — justification for `gmail.readonly`, including why narrower scopes are not enough (`gmail.metadata` cannot supply message bodies, which the brief needs), declared scopes matching what the app requests, and an unlisted English demo video (below). Google says this can take several weeks.
3. **Security assessment (CASA)** — an annual assessment by a Google-approved assessor under the App Defense Alliance CASA framework, because restricted data is stored/transmitted through a server. Google assigns assurance level AL1 or AL2 by user count, scopes, and other signals; the level can rise, and once AL2 it stays AL2. Reassessment is due at least every 12 months from the Letter of Assessment, as a full test even if nothing changed. Google's pages do not state the assessor's price — budget for a paid third-party assessment and do not assume it is free.

Public launch is a recurring annual compliance commitment, not a one-time form. Start months before launch, on a **separate production project**. Google policy requires separate Cloud projects for testing and production.

## Public-launch checklist

| Requirement             | Status guidance                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Minimal scope           | Request only `gmail.readonly`. Console configuration must match what the app requests, and granted scopes must be checked at runtime.                                                                                 |
| Owned domain            | A stable custom domain you control. Verify the top private domain in Google Search Console. A temporary preview URL will not pass. The hosting/domain decision gates everything on this page.                         |
| Public homepage         | Live on the verified domain, describing what MailDM does.                                                                                                                                                             |
| Privacy policy          | Live on the **same** domain. Must disclose how MailDM accesses, uses, stores, and shares Google user data, and comply with Limited Use (below). Needs a real, operating support contact — "DM the bot" is not enough. |
| Terms                   | Live on the same domain.                                                                                                                                                                                              |
| Consent branding        | Name, logo, support email, developer contact, homepage, privacy, and terms URLs in Google Auth Platform.                                                                                                              |
| Demo video              | Unlisted, in English. Show the consent flow, the app name on the consent screen, the client ID in the address bar, and each restricted scope's functionality (outline below).                                         |
| Verification submission | Through the Google Auth Platform Verification Center, after branding is published. Answer follow-ups promptly.                                                                                                        |
| Security assessment     | Plan and budget before rollout. Trust & Safety tells you when to start; it is the final step of restricted-scope review.                                                                                              |
| Separate projects       | Testing project stays separate from the production project.                                                                                                                                                           |

## Privacy-policy disclosure alignment

The homepage and privacy policy must match what the code actually does. At minimum, disclose:

- MailDM requests `gmail.readonly` and queries unread mail; it does not send, delete, archive, label, or mark mail as read.
- Bounded mail text is sent to the **user-selected AI provider** (name them: OpenAI, Anthropic, NVIDIA) using the user's own key, to create the brief. Using the user's key does not remove the disclosure duty. Address each provider's retention terms.
- Refresh tokens and AI keys are encrypted at rest (AES-256-GCM).
- Raw message bodies are not stored. **Brief headline/overview text is kept for 30 days, then purged.** Say the number; "safe delivery history" alone is not a retention policy.
- Discord can see DM and modal content, including delivered briefs and the key-entry modal.
- Users can disconnect one account or delete all their data from Discord DM, and can revoke access at `myaccount.google.com/permissions`. Briefs already delivered remain in Discord DM history.
- **Limited Use affirmation:** Google Workspace data is not used to develop, improve, or train generalized / non-personalized AI/ML models. Transferring Workspace data to train or improve a generalized model is prohibited, for raw and derived data. The privacy policy must say this explicitly for AI/ML use cases.

If any line above stops being true, fix the policy and the code together. Reviewers read both.

## Demo video outline

Record an **unlisted** English video after the private test flow works end to end:

1. The public MailDM homepage on the verified domain.
2. Discord `/sample`, then `/start`.
3. A user-initiated `/connect provider:gmail` request in DM.
4. The Google consent screen: app name visible, read-only scope visible, client ID in the address bar.
5. Successful linking, then `/accounts`.
6. AI provider/model/key setup without exposing the key.
7. `/set-time`, then a real `/summary-now` brief.
8. `/disconnect` or `/delete-my-data` to show user control and deletion.

## References

- Restricted-scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Brand verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- OAuth 2.0 policies (exceptions, Limited Use): https://developers.google.com/identity/protocols/oauth2/policies
- Manage app audience (Testing, Personal, user caps): https://support.google.com/cloud/answer/15549945
- Security assessment (CASA): https://support.google.com/cloud/answer/13465431
- Annual recertification: https://support.google.com/cloud/answer/13463816
- App privacy policy requirements: https://support.google.com/cloud/answer/13806988
- Gmail scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
