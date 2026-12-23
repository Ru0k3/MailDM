import { createHash, randomUUID } from "node:crypto";
import {
  capItemsForBrief,
  getAiAdapter,
  resolveSupportedModel,
  screenModelText,
} from "./aiProviders";
import { sendDiscordDirectMessage } from "./discord";
import { decryptCredential } from "./maildmCrypto";
import {
  claimSummaryJob,
  completeSummaryJob,
  createOrGetSummaryJob,
  failSummaryJob,
  getActiveAiCredential,
  getDiscordUserById,
  getProcessedExternalIds,
  listActiveGmailAccounts,
  markAccountNeedsReauthorization,
} from "./maildmDb";
import { SUMMARY_LIMITS } from "./maildmConfig";
import { gmailSourceAdapter } from "./gmail";
import {
  MaildmError,
  NO_IMPORTANT_MAIL_MESSAGE,
  safeErrorCode,
  type NormalizedSourceItem,
  type StructuredBrief,
} from "./maildmTypes";

/**
 * Scheduler contract (DST): the scheduler owns mapping a local wall-clock
 * delivery time to an instant and supplies `localDate` for that intended
 * local day. Nonexistent local times (spring-forward gap) must be mapped
 * by the scheduler to the first valid minute of the same local date, and
 * ambiguous times (fall-back) to the first occurrence only. This workflow
 * guarantees the other half: the scheduled idempotency key is per
 * (schedule, localDate), so a repeated ambiguous hour or a late retry
 * crossing midnight can never deliver a second scheduled brief for a date
 * that already has one, and a manual brief never consumes that key.
 */

/** Hard cap on paid attempts per job, read from the job's attemptCount. */
export const MAX_DIGEST_ATTEMPTS = 4;

/**
 * Deterministic Discord nonce for one digest send, derived from the job
 * id and the send path. A retry of the same job (crash after Discord
 * accepted the DM but before completion was recorded, lease reclaim,
 * 429/network retry inside the Discord client) reuses the nonce, so
 * Discord's enforce_nonce dedupes instead of double-delivering. Distinct
 * paths of one job get distinct nonces so a setup notice can never
 * swallow the brief itself. 25 chars is Discord's nonce cap.
 */
export function digestNonce(jobId: number, path: string): string {
  return createHash("sha256")
    .update(`maildm-digest:${jobId}:${path}`)
    .digest("hex")
    .slice(0, 25);
}

function truncateForDiscord(content: string): string {
  return content.length <= SUMMARY_LIMITS.maxDiscordMessageCharacters
    ? content
    : `${content.slice(0, SUMMARY_LIMITS.maxDiscordMessageCharacters - 1).trimEnd()}…`;
}

/**
 * Escape email/model-derived text for Discord markdown and strip links and
 * mentions. Rendered brief fields are untrusted at this sink even though
 * provenance fields come from headers and summaries were screened upstream.
 */
export function escapeDiscordText(value: string, maxLength = 600): string {
  return screenModelText(value, maxLength).replace(/([\\`*_~|>#])/g, "\\$1");
}

export function formatBrief(
  brief: StructuredBrief,
  options: { warnings?: string[] } = {}
): string {
  const warnings = (options.warnings ?? []).map(warning =>
    escapeDiscordText(warning, 300)
  );
  if (brief.noImportantMail || brief.items.length === 0) {
    return truncateForDiscord(
      [NO_IMPORTANT_MAIL_MESSAGE, ...warnings].join("\n\n")
    );
  }
  const header = [
    `**${escapeDiscordText(brief.headline, 240)}**`,
    escapeDiscordText(brief.overview, 1600),
    "",
  ];
  const blocks = brief.items.map((item, index) => {
    const date = item.receivedAt ? ` · ${item.receivedAt.slice(0, 10)}` : "";
    return [
      `**${index + 1}. [${escapeDiscordText(item.sourceLabel, 120)}] ${escapeDiscordText(item.subject, 300)}**`,
      `From: ${escapeDiscordText(item.sender, 240)} · ${item.priority}${date}`,
      `${escapeDiscordText(item.summary, 600)} _${escapeDiscordText(item.reason, 320)}_`,
    ].join("\n");
  });
  const warningBlock = warnings.length > 0 ? `\n\n${warnings.join("\n")}` : "";
  // Fit whole items; never cut one mid-sentence or silently drop the tail.
  const lines = [...header];
  let included = 0;
  for (const block of blocks) {
    const candidate = [...lines, block].join("\n");
    const omitted = blocks.length - included - 1;
    const suffix = `${omitted > 0 ? `\n…and ${omitted} more item${omitted === 1 ? "" : "s"}.` : ""}${warningBlock}`;
    if (
      candidate.length + suffix.length >
      SUMMARY_LIMITS.maxDiscordMessageCharacters
    )
      break;
    lines.push(block);
    included += 1;
  }
  if (included === 0) {
    // Even one item plus warnings overflows: headline + count still briefs.
    lines.push(
      `…and ${blocks.length} item${blocks.length === 1 ? "" : "s"} (open Gmail to read them).`
    );
  } else if (included < blocks.length) {
    lines.push(
      `…and ${blocks.length - included} more item${blocks.length - included === 1 ? "" : "s"}.`
    );
  }
  return truncateForDiscord(`${lines.join("\n")}${warningBlock}`);
}

function feedbackComponents(jobId: number) {
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 2,
          label: "Helpful",
          emoji: { name: "👍" },
          custom_id: `maildm:feedback:up:${jobId}`,
        },
        {
          type: 2,
          style: 2,
          label: "Not helpful",
          emoji: { name: "👎" },
          custom_id: `maildm:feedback:down:${jobId}`,
        },
      ],
    },
  ];
}

export function deliveryDateInTimezone(date: Date, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(date)
    .reduce(
      (value, part) =>
        part.type === "literal" ? value : { ...value, [part.type]: part.value },
      {} as Record<string, string>
    );
}

export function deliveryDateString(date: Date, timezone: string) {
  const parts = deliveryDateInTimezone(date, timezone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export type DigestRunResult =
  | { status: "delivered"; itemCount: number; setupIncomplete?: boolean }
  | { status: "already_delivered" }
  | { status: "already_claimed" }
  | { status: "attempts_exhausted"; attemptCount: number }
  | { status: "failed_permanent"; safeCode: string }
  | { status: "reauthorization_required"; itemCount: 0 };

function classifyDeliveryError(error: unknown): MaildmError {
  if (error instanceof MaildmError) return error;
  const status = (error as { status?: unknown } | null)?.status;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof status === "number") {
    if (status === 403 || code === 50007) {
      return new MaildmError(
        "Discord DM is closed for this user",
        "permanent",
        "discord_dm_closed",
        status
      );
    }
    if (status === 429)
      return new MaildmError(
        "Discord rate limit reached",
        "quota",
        "discord_rate_limited",
        status
      );
    if (status >= 500)
      return new MaildmError(
        "Discord delivery failed",
        "transient",
        `discord_http_${status}`,
        status
      );
    return new MaildmError(
      "Discord delivery failed",
      "permanent",
      `discord_http_${status}`,
      status
    );
  }
  if (error instanceof Error && error.message === "summary_job_claim_lost") {
    return new MaildmError(
      "Summary job claim was lost",
      "permanent",
      "summary_job_claim_lost"
    );
  }
  // Unknown failures are retryable only within the attempt cap.
  return new MaildmError("Digest failed", "transient", safeErrorCode(error));
}

export async function runDigestForSchedule(input: {
  scheduleId: number;
  discordUserId: number;
  localDate: string;
  /**
   * "scheduled" (default) uses the per-local-date idempotency key.
   * "manual" (/summary-now) uses a separate key, so a manual brief never
   * consumes the day's scheduled brief; processed-item dedup still stops
   * the same mail being briefed twice. Pass manualRunId to make retries
   * of one manual invocation idempotent.
   */
  kind?: "scheduled" | "manual";
  manualRunId?: string;
  maxAttempts?: number;
}): Promise<DigestRunResult> {
  const kind = input.kind ?? "scheduled";
  const manualRunId = /^[a-zA-Z0-9_-]{1,64}$/.test(input.manualRunId ?? "")
    ? input.manualRunId
    : randomUUID().replaceAll("-", "");
  const idempotencyKey =
    kind === "manual"
      ? `digest-manual:${input.scheduleId}:${input.localDate}:${manualRunId}`
      : `digest:${input.scheduleId}:${input.localDate}`;
  const job = await createOrGetSummaryJob(
    input.scheduleId,
    input.discordUserId,
    input.localDate,
    idempotencyKey
  );
  if (!job || job.status === "delivered")
    return { status: "already_delivered" };
  // A permanent failure is terminal for this job: never claim (and never
  // re-pay the AI provider) again, however often the scheduler ticks.
  if (job.lastSafeErrorCode?.startsWith("permanent_")) {
    return { status: "failed_permanent", safeCode: job.lastSafeErrorCode };
  }
  const maxAttempts = input.maxAttempts ?? MAX_DIGEST_ATTEMPTS;
  if (job.attemptCount >= maxAttempts) {
    return { status: "attempts_exhausted", attemptCount: job.attemptCount };
  }
  const claimToken = await claimSummaryJob(job.id);
  if (!claimToken) return { status: "already_claimed" };

  try {
    const user = await getDiscordUserById(input.discordUserId);
    if (!user)
      throw new MaildmError(
        "Discord user is missing",
        "permanent",
        "discord_user_missing"
      );
    const accounts = await listActiveGmailAccounts(user.id);

    const deliverNotice = async (
      headline: string,
      overview: string,
      path: string
    ): Promise<DigestRunResult> => {
      const delivery = await sendDiscordDirectMessage(
        user.discordUserId,
        truncateForDiscord(`${headline}\n\n${overview}`),
        {
          components: feedbackComponents(job.id),
          nonce: digestNonce(job.id, path),
        }
      );
      await completeSummaryJob({
        jobId: job.id,
        discordUserId: user.id,
        headline: headline.slice(0, 240),
        overview,
        itemCount: 0,
        noImportantMail: false,
        discordMessageId: delivery.deliveryId,
        claimToken,
        processedByAccount: [],
      });
      return { status: "delivered", itemCount: 0, setupIncomplete: true };
    };

    if (accounts.length === 0) {
      return await deliverNotice(
        "MailDM setup is incomplete",
        "No Gmail account is connected yet, so there is no mail to brief. Use /connect gmail in this DM to finish setup.",
        "notice-no-gmail"
      );
    }

    const processed = await getProcessedExternalIds(
      accounts.map(account => account.id)
    );
    // Fair-share fetch limits so N accounts cannot multiply the prompt:
    // the aggregate AI input cap is enforced again in capItemsForBrief.
    const perAccountLimits = {
      maxItems: Math.max(
        1,
        Math.min(SUMMARY_LIMITS.maxItems, Math.ceil(24 / accounts.length))
      ),
      maxBodyCharacters: SUMMARY_LIMITS.maxBodyCharacters,
      maxTotalCharacters: Math.max(
        1_000,
        Math.min(
          SUMMARY_LIMITS.maxTotalCharacters,
          Math.ceil(24_000 / accounts.length)
        )
      ),
    };
    const fetchedItems: NormalizedSourceItem[] = [];
    const reauthorizationNeeded: Array<{ id: number; label: string }> = [];
    const transientFailures: Array<{
      id: number;
      label: string;
      kind: string;
      safeCode: string;
    }> = [];
    const permanentFailures: Array<{ id: number; label: string }> = [];
    for (const account of accounts) {
      try {
        const items = await gmailSourceAdapter.fetchUnreadItems({
          accountId: account.id,
          ownerDiscordUserId: user.id,
          encryptedRefreshToken: account.encryptedRefreshToken,
          limits: perAccountLimits,
          processedExternalIds: processed.get(account.id) ?? new Set<string>(),
        });
        fetchedItems.push(
          ...items.map(item => ({ ...item, sourceLabel: account.label }))
        );
      } catch (error) {
        const classified = classifyDeliveryError(error);
        if (classified.kind === "reauth") {
          // Only invalid_grant reaches here: the grant is genuinely dead.
          await markAccountNeedsReauthorization(
            account.id,
            classified.safeCode
          );
          reauthorizationNeeded.push({ id: account.id, label: account.label });
        } else if (classified.retryable) {
          // Quota/transient: account stays connected; mail resurfaces on
          // the next run because nothing is marked processed for it.
          transientFailures.push({
            id: account.id,
            label: account.label,
            kind: classified.kind,
            safeCode: classified.safeCode,
          });
        } else {
          permanentFailures.push({ id: account.id, label: account.label });
        }
      }
    }

    const warnings: string[] = [];
    if (reauthorizationNeeded.length > 0) {
      warnings.push(
        `Action required: reauthorize ${reauthorizationNeeded.map(account => `#${account.id} ${account.label}`).join(", ")} with /reauthorize <account_id>.`
      );
    }
    if (transientFailures.length > 0) {
      warnings.push(
        `MailDM could not check ${transientFailures.map(account => account.label).join(", ")} this time (temporary Gmail error); it will retry on the next brief.`
      );
    }
    if (permanentFailures.length > 0) {
      warnings.push(
        `MailDM could not check ${permanentFailures.map(account => account.label).join(", ")}; reconnect it with /connect gmail if this continues.`
      );
    }

    if (
      fetchedItems.length === 0 &&
      reauthorizationNeeded.length > 0 &&
      transientFailures.length === 0
    ) {
      const delivery = await sendDiscordDirectMessage(
        user.discordUserId,
        truncateForDiscord(
          `MailDM needs you to reauthorize: ${reauthorizationNeeded.map(account => `#${account.id} ${escapeDiscordText(account.label, 120)}`).join(", ")}. Open a private DM with MailDM and use /reauthorize <account_id>.`
        ),
        {
          components: feedbackComponents(job.id),
          nonce: digestNonce(job.id, "reauthorization"),
        }
      );
      await completeSummaryJob({
        jobId: job.id,
        discordUserId: user.id,
        headline: "Gmail reauthorization required",
        overview: "One or more Gmail accounts could not be refreshed.",
        itemCount: 0,
        noImportantMail: false,
        discordMessageId: delivery.deliveryId,
        claimToken,
        processedByAccount: [],
      });
      return { status: "reauthorization_required", itemCount: 0 };
    }
    if (fetchedItems.length === 0 && transientFailures.length > 0) {
      // Do not send a false "no mail" brief: fail retryably within the cap.
      throw new MaildmError(
        "Gmail fetch failed temporarily",
        transientFailures[0]?.kind === "quota" ? "quota" : "transient",
        transientFailures[0]?.safeCode ?? "gmail_fetch_transient"
      );
    }

    const unreadItems = capItemsForBrief(fetchedItems);
    const credential =
      unreadItems.length > 0 ? await getActiveAiCredential(user.id) : null;
    if (unreadItems.length > 0 && !credential) {
      return await deliverNotice(
        "MailDM setup is incomplete",
        "Unread mail is waiting, but no AI provider key is configured. Use /set-ai-provider, /set-model, and /set-ai-key in this DM; your mail has not been marked as briefed.",
        "notice-no-ai-key"
      );
    }

    let brief: StructuredBrief;
    if (unreadItems.length === 0) {
      brief = {
        headline: NO_IMPORTANT_MAIL_MESSAGE,
        overview: NO_IMPORTANT_MAIL_MESSAGE,
        items: [],
        noImportantMail: true,
      };
    } else {
      const resolved = resolveSupportedModel(
        credential!.provider,
        credential!.model
      );
      if (resolved.migratedFrom) {
        warnings.push(
          `Your AI model was updated from ${resolved.migratedFrom} to ${resolved.model} because the old model is no longer available.`
        );
      }
      brief = await getAiAdapter(credential!.provider).createBrief({
        apiKey: decryptCredential(credential!.encryptedApiKey, {
          purpose: `ai-key:${credential!.provider}`,
          ownerId: user.id,
        }),
        model: resolved.model,
        items: unreadItems,
        // Present once the DB/Discord layers store a compatible base URL.
        baseUrl: (credential as { baseUrl?: string }).baseUrl,
      });
    }

    const delivery = await sendDiscordDirectMessage(
      user.discordUserId,
      formatBrief(brief, { warnings }),
      {
        components: feedbackComponents(job.id),
        nonce: digestNonce(job.id, "brief"),
      }
    );
    // Transactional completion: history + processed ids + delivered fence
    // land together. Only mail actually included in the AI input is marked
    // processed; aggregate-capped mail resurfaces next run.
    const processedByAccount = accounts.map(account => ({
      accountId: account.id,
      externalIds: unreadItems
        .filter(item => item.sourceAccountId === account.id)
        .map(item => item.externalId),
    }));
    try {
      await completeSummaryJob({
        jobId: job.id,
        discordUserId: user.id,
        headline: (brief.noImportantMail
          ? NO_IMPORTANT_MAIL_MESSAGE
          : brief.headline
        ).slice(0, 240),
        overview: brief.noImportantMail
          ? NO_IMPORTANT_MAIL_MESSAGE
          : brief.overview,
        itemCount: brief.items.length,
        noImportantMail: brief.noImportantMail,
        discordMessageId: delivery.deliveryId,
        claimToken,
        processedByAccount,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "summary_job_claim_lost"
      ) {
        return { status: "already_delivered" };
      }
      throw error;
    }
    return { status: "delivered", itemCount: brief.items.length };
  } catch (error) {
    const classified = classifyDeliveryError(error);
    if (classified.kind === "permanent") {
      await failSummaryJob(
        job.id,
        `permanent_${classified.safeCode}`.slice(0, 80),
        claimToken
      ).catch(() => false);
      return {
        status: "failed_permanent",
        safeCode: `permanent_${classified.safeCode}`,
      };
    }
    await failSummaryJob(job.id, classified.safeCode, claimToken).catch(
      () => false
    );
    throw classified;
  }
}
