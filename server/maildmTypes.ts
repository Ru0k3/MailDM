export const SOURCE_PROVIDERS = [
  "gmail",
  "outlook",
  "slack",
  "github",
] as const;
export type SourceProvider = (typeof SOURCE_PROVIDERS)[number];

export const AI_PROVIDERS = [
  "openai",
  "anthropic",
  "nvidia",
  "compatible",
] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/**
 * Shared failure taxonomy. Every external call (Google, Gmail, AI provider)
 * classifies its failure into exactly one kind so callers can decide —
 * deterministically, outside the model — whether to reauthorize, retry with
 * backoff, or stop paying for retries:
 *
 * - "reauth":    the stored grant is dead (Google `invalid_grant`). Only
 *                this kind may move an account to reauthorization_required.
 * - "quota":     rate-limited / quota-exceeded. Retryable after backoff.
 * - "transient": network error, timeout, provider 5xx. Retryable.
 * - "permanent": bad key, retired/unknown model, refusal, truncated or
 *                unparseable output, bad configuration. Retrying the same
 *                input would only re-pay, so it must not be retried.
 */
export type MaildmErrorKind = "reauth" | "quota" | "transient" | "permanent";

export class MaildmError extends Error {
  readonly retryable: boolean;
  constructor(
    message: string,
    readonly kind: MaildmErrorKind,
    /** Lowercase snake_case code safe to persist/log (no user content). */
    readonly safeCode: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "MaildmError";
    this.retryable = kind === "quota" || kind === "transient";
  }
}

export function isMaildmError(error: unknown): error is MaildmError {
  return error instanceof MaildmError;
}

/** Safe persisted code for any thrown value; never derived from message text. */
export function safeErrorCode(
  error: unknown,
  fallback = "digest_failed"
): string {
  if (error instanceof MaildmError) return error.safeCode;
  if (error instanceof Error && /^[a-z][a-z0-9_]{0,79}$/.test(error.message))
    return error.message;
  return fallback;
}

export type NormalizedSourceItem = {
  sourceProvider: SourceProvider;
  sourceAccountId: number;
  externalId: string;
  threadId?: string;
  sourceLabel: string;
  sender: string;
  subject: string;
  receivedAt: Date;
  text: string;
  importance?: "low" | "normal" | "high";
};

export type SourceFetchLimits = {
  maxItems: number;
  maxBodyCharacters: number;
  maxTotalCharacters: number;
};

export type SourceProviderAdapter = {
  readonly provider: SourceProvider;
  fetchUnreadItems(input: {
    accountId: number;
    /** Internal owner id, for AAD-bound credential decrypt. */
    ownerDiscordUserId?: number;
    encryptedRefreshToken: string;
    limits: SourceFetchLimits;
    processedExternalIds: Set<string>;
  }): Promise<NormalizedSourceItem[]>;
};

export type StructuredBriefItem = {
  /**
   * Grounding id assigned by MailDM before the AI call ("item-1", …). The
   * model may only reference these ids; label/subject/sender below are
   * copied from the source email in code, never taken from model output.
   */
  itemId: string;
  sourceLabel: string;
  subject: string;
  sender: string;
  receivedAt?: string;
  priority: "high" | "medium" | "low";
  summary: string;
  reason: string;
};

export type StructuredBrief = {
  headline: string;
  overview: string;
  items: StructuredBriefItem[];
  noImportantMail: boolean;
};

export type AiCredentialValidation = {
  valid: boolean;
  safeMessage?: string;
  /**
   * Why validation failed, when it did. "invalid_key" (401/403) is the only
   * outcome that proves the key itself is bad; "rate_limited"/"transient"
   * mean "try again", and "model_unavailable" means the key authenticated
   * but cannot use the selected model.
   */
  classification?:
    | "ok"
    | "invalid_key"
    | "rate_limited"
    | "transient"
    | "model_unavailable"
    | "permanent";
  retryable?: boolean;
};

export type AiProviderAdapter = {
  readonly provider: AiProvider;
  validateCredential(
    apiKey: string,
    options?: { model?: string; baseUrl?: string }
  ): Promise<AiCredentialValidation>;
  createBrief(input: {
    apiKey: string;
    model: string;
    items: NormalizedSourceItem[];
    /** Required for the generic OpenAI-compatible provider; ignored otherwise. */
    baseUrl?: string;
  }): Promise<StructuredBrief>;
};

export type DeliveryAdapter = {
  sendDirectMessage(input: {
    discordUserId: string;
    content: string;
  }): Promise<{ deliveryId: string }>;
};

export const NO_IMPORTANT_MAIL_MESSAGE = "No important unread mail today";
