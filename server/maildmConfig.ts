import type { AiProvider } from "./maildmTypes";

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";
export const GOOGLE_AUTHORIZATION_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL =
  "https://www.googleapis.com/oauth2/v3/userinfo";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** Discord interaction context for a bot DM (GUILD=0, BOT_DM=1, PRIVATE_CHANNEL=2). */
export const DISCORD_BOT_DM_CONTEXT = 1;
/** Discord integration type for a guild-installed app (the bot). */
export const DISCORD_GUILD_INSTALL = 0;

/**
 * Per-user cooldowns for expensive/destructive Discord actions. Enforced
 * in-memory (single-process deployment); the summary job's DB idempotency
 * key remains the durable guard for digests.
 */
export const INTERACTION_COOLDOWNS_MS = {
  "summary-now": 60_000,
  "api-key-modal": 20_000,
  disconnect: 10_000,
  "delete-my-data": 30_000,
  connect: 15_000,
} as const;

export const SUMMARY_LIMITS = {
  maxItems: 18,
  maxBodyCharacters: 1_800,
  maxTotalCharacters: 16_000,
  maxDiscordMessageCharacters: 1_900,
} as const;

/**
 * Model catalogue, verified against official provider docs on 2026-12-24.
 * Re-verify at least monthly: providers retire models on a few months'
 * notice, and a retired default breaks every brief for that provider.
 * - OpenAI: gpt-4o-mini / gpt-4.1-mini shut down 2027-01-14; the
 *   deprecations page names gpt-6-luna as the replacement for both
 *   (developers.openai.com/api/docs/deprecations). gpt-6.1-terra is the
 *   documented step-up tier (api/docs/guides/latest-model).
 * - Anthropic: claude-sonnet-4-5-20250929 was retired 2026-11-30 with
 *   claude-sonnet-5-6 as replacement; claude-haiku-5-5 is the documented
 *   fast/cost-effective tier (platform.claude.com/docs/en/about-claude/
 *   model-deprecations and .../claude_api_primer).
 * - NVIDIA: meta/llama-3.3-70b-instruct's hosted endpoint is deprecated
 *   and deepseek-ai/deepseek-r1 is not in the hosted LLM API list
 *   (docs.api.nvidia.com/nim/reference/llm-apis; build.nvidia.com model
 *   pages). Both replacements below are current free hosted endpoints in
 *   that list; smoke-test with a real key before relying on either.
 */
export const MODEL_CATALOG_REVIEWED_AT = "2026-12-24";

export const RECOMMENDED_MODELS: Record<AiProvider, readonly string[]> = {
  openai: ["gpt-6-luna", "gpt-6.1-terra"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-6"],
  nvidia: [
    "nvidia/nemotron-3.5-bolt-e4b",
    "nvidia/nemotron-3.5-lightning-30b-a3b",
  ],
  compatible: [],
};

export const getRecommendedModels = (provider: AiProvider): readonly string[] =>
  RECOMMENDED_MODELS[provider];

export const isRecommendedModel = (
  provider: AiProvider,
  model: string
): boolean => getRecommendedModels(provider).includes(model);
