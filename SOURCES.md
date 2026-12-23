# MailDM Integration Sources

Primary documentation for every external system MailDM talks to. If a claim in the README, setup guide, or privacy copy cannot be traced to a page here (or to the code), treat the claim as unproven and fix it.

## Discord

MailDM is a Discord HTTP-interactions app. There is no gateway connection and no Message Content Intent.

- Interactions overview: https://docs.discord.com/developers/interactions/overview
- Receiving and responding (Ed25519 signature check on timestamp + raw body, `401` on failure, PING/PONG, 3-second initial response, 15-minute interaction token, defer and modal response types): https://docs.discord.com/developers/interactions/receiving-and-responding
- Application commands (command contexts, including bot-DM context): https://docs.discord.com/developers/interactions/application-commands
- Rate limits (per-route and global limits, `429` and `retry_after` handling; do not hard-code limits): https://docs.discord.com/developers/topics/rate-limits
- User resource (Create DM): https://docs.discord.com/developers/resources/user
- Message resource (Create Message, 2,000-character content limit, `allowed_mentions`): https://docs.discord.com/developers/resources/message
- Getting started (bot token handling: never share it, never commit it): https://docs.discord.com/developers/quick-start/getting-started

Design points that come from these pages: verify every interaction before parsing; answer within 3 seconds (defer slow work); keep DMs user-initiated (scheduled briefs are opt-in via `/set-time`, and `/delete-my-data` stops them); set `allowed_mentions` so mail text cannot ping people.

## Google OAuth and Gmail

Gmail linking uses Google's web-server OAuth authorization-code flow with offline access. MailDM requests one restricted scope, `https://www.googleapis.com/auth/gmail.readonly`, queries unread mail with `is:unread`, and reads messages through the list and get endpoints. It never calls a Gmail operation that changes mail state.

- Web-server OAuth flow: https://developers.google.com/identity/protocols/oauth2/web-server
- OAuth best practices: https://developers.google.com/identity/protocols/oauth2/resources/best-practices
- OAuth 2.0 policies (restricted scopes, exceptions, Limited Use): https://developers.google.com/identity/protocols/oauth2/policies
- Gmail scopes (`gmail.readonly` is restricted): https://developers.google.com/workspace/gmail/api/auth/scopes
- `users.messages.list`: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
- `users.getProfile` (account email under `gmail.readonly`): https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile
- Gmail API quotas: https://developers.google.com/workspace/gmail/api/guides/quotas
- Manage app audience (Testing status, 100 test users, 7-day authorization expiry, Personal user type, production user cap): https://support.google.com/cloud/answer/15549945
- Restricted-scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Brand verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- Security assessment (CASA): https://support.google.com/cloud/answer/13465431
- Annual recertification: https://support.google.com/cloud/answer/13463816
- Verification requirements: https://support.google.com/cloud/answer/13464321
- App privacy policy requirements: https://support.google.com/cloud/answer/13806988

The launch consequences of these rules — Testing-mode 7-day expiry, the Personal path, the 100-user cap, and CASA — are worked through in [GOOGLE_VERIFICATION.md](./GOOGLE_VERIFICATION.md).

## AI providers

Users bring their own API key. MailDM calls the selected provider directly from the server, sends bounded mail text as untrusted data, and validates the structured JSON brief before delivery. The recommended model list is `RECOMMENDED_MODELS` in `server/maildmConfig.ts`; providers retire models, so re-check deprecation pages before quoting or changing model names.

- OpenAI Responses API (MailDM sets `store: false` so responses are not stored provider-side): https://developers.openai.com/api/reference/resources/responses/methods/create/
- OpenAI deprecations: https://developers.openai.com/api/docs/deprecations
- Anthropic Messages API (top-level system instruction, one user-content message): https://platform.claude.com/docs/en/api/messages
- Anthropic model deprecations: https://platform.claude.com/docs/en/about-claude/model-deprecations
- NVIDIA hosted inference API (OpenAI-compatible chat completions at `integrate.api.nvidia.com`): https://docs.api.nvidia.com/nim/reference/llm-apis

Key validation only proves a key authenticates. It does not prove model access, quota, or billing. Docs and error messages must not claim more than that.

## Email prompt injection

Email content is indirect prompt-injection surface: sender, subject, body, and hidden text are all attacker-controlled.

- OWASP LLM Prompt Injection Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html

Design points that come from it: prompt wording and delimiters are not a security boundary; the model gets no tools and no actions; output is validated deterministically outside the model and treated as untrusted at the Discord sink (escaping, no live mentions); provenance shown to the user comes from source data, not from the model.

## Scheduling and hosting

Daily delivery runs inside the MailDM process from schedules stored in MySQL. No external scheduler, callback service, or platform-specific cron is part of the design. The hosting requirements that follow from this — always-on process, stable HTTPS domain, MySQL, migrations as a release step — are in [SETUP_AND_TEST.md](./SETUP_AND_TEST.md).
