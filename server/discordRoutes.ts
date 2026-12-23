import { eq } from "drizzle-orm";
import type { Express, Request, Response } from "express";
import express from "express";
import { connectedAccounts } from "../drizzle/schema";
import { getAiAdapter } from "./aiProviders";
import { getDb } from "./db";
import {
  claimInteractionId,
  commandOption,
  componentAcknowledgement,
  cooldownRemainingMs,
  deferredInteractionResponse,
  escapeDiscordMarkdown,
  interactionResponse,
  interactionUser,
  isDirectMessageInteraction,
  recordCooldown,
  sendDiscordInteractionFollowup,
  type DiscordInteraction,
  verifyDiscordRequest,
} from "./discord";
import { ENV } from "./env";
import {
  createGmailAuthorizationUrl,
  MAX_GMAIL_ACCOUNTS_PER_USER,
  revokeGoogleRefreshToken,
  revokePendingGrantsForUser,
} from "./gmailOAuth";
import { credentialFingerprint, encryptCredential } from "./maildmCrypto";
import {
  getRecommendedModels,
  INTERACTION_COOLDOWNS_MS,
  isRecommendedModel,
} from "./maildmConfig";
import {
  createOAuthState,
  deleteDiscordUserData,
  disconnectAccount,
  getGmailAccount,
  getScheduleByDiscordUserId,
  listConnectedAccounts,
  recordAuditEvent,
  recordSummaryFeedback,
  setAiSelection,
  upsertAiCredential,
  upsertDiscordUser,
  upsertSchedulePreference,
} from "./maildmDb";
import { deliveryDateString, runDigestForSchedule } from "./maildmWorkflow";

type ConfigurableProvider = "openai" | "anthropic" | "nvidia";

function isConfigurableProvider(value: string): value is ConfigurableProvider {
  return value === "openai" || value === "anthropic" || value === "nvidia";
}

function dmOnly(res: Response) {
  return interactionResponse(
    res,
    "For your privacy, please open a direct message with MailDM and run this command there.",
    { ephemeral: true }
  );
}

function sanitizeLabel(value: string | undefined) {
  const clean = (value ?? "Gmail").replace(/[^a-zA-Z0-9\s._-]/g, "").trim();
  return (clean || "Gmail").slice(0, 120);
}

function modalResponse(
  res: Response,
  customId: string,
  title: string,
  label: string
) {
  return res.status(200).json({
    type: 9,
    data: {
      custom_id: customId,
      title,
      components: [
        {
          type: 1,
          components: [
            {
              type: 4,
              custom_id: "api_key",
              label,
              style: 1,
              min_length: 10,
              max_length: 3000,
              required: true,
            },
          ],
        },
      ],
    },
  });
}

function modalValue(interaction: DiscordInteraction) {
  const data = interaction.data as unknown as
    | {
        components?: Array<{
          components?: Array<{ custom_id?: string; value?: string }>;
        }>;
      }
    | undefined;
  return data?.components
    ?.flatMap(row => row.components ?? [])
    .find(component => component.custom_id === "api_key")
    ?.value?.trim();
}

function scheduleInput(time: string | undefined, timezone: string | undefined) {
  if (!time || !timezone || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(time))
    throw new Error("invalid_schedule");
  Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
  return { time, timezone };
}

const sampleBrief = [
  "**Your sample MailDM brief**",
  "This illustrative example is available before MailDM connects to Gmail. It does not use your data.",
  "",
  "**1. [Work] Project decision requested**",
  "A teammate is waiting for your approval before the next milestone. _Needs a reply today._",
  "",
  "**2. [Personal] Upcoming appointment**",
  "A reminder includes a date and preparation details. _Worth adding to your calendar._",
].join("\n");

async function configureDailySchedule(
  discordUserId: number,
  time: string,
  timezone: string
) {
  // The in-process scheduler (server/scheduler.ts) scans delivery_schedules,
  // so setting a time is just saving the preference — no external job to arm.
  const schedule = await upsertSchedulePreference(
    discordUserId,
    time,
    timezone
  );
  if (!schedule) throw new Error("schedule_creation_failed");
  return schedule;
}

async function requireDiscordUser(user: {
  id: string;
  displayName: string | null;
}) {
  const discordUser = await upsertDiscordUser(user.id, user.displayName);
  if (!discordUser) throw new Error("discord_user_creation_failed");
  return discordUser;
}

function genericErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.includes("Google OAuth")
    ? "Google OAuth is not configured yet. Add the exact callback URL and credentials before connecting Gmail."
    : "MailDM could not complete that request. Please try again shortly.";
}

/**
 * Ack inside Discord's 3-second window (ephemeral defer), run the slow work,
 * then edit the original response. Used for anything touching the DB or an
 * external API; the modal-opening command is the one path that must answer
 * immediately with the modal itself.
 */
function deferAndEdit(
  res: Response,
  interaction: DiscordInteraction,
  work: () => Promise<string>
): void {
  deferredInteractionResponse(res, { ephemeral: true });
  void (async () => {
    let content: string;
    try {
      content = await work();
    } catch (error) {
      console.warn(
        `[Discord] Interaction ${interaction.id} failed: ${error instanceof Error ? error.name : "unknown"}`
      );
      content = genericErrorMessage(error);
    }
    try {
      await sendDiscordInteractionFollowup(interaction.token, content);
    } catch (error) {
      console.warn(
        `[Discord] Follow-up edit for interaction ${interaction.id} failed: ${error instanceof Error ? error.name : "unknown"}`
      );
    }
  })();
}

/**
 * OAuth link minting (/connect + /reauthorize share one bucket) is capped
 * at one link per 15s per user: every mint writes an oauth_states row and
 * hands out a live Google consent URL, so alternating commands must not
 * double the rate.
 */
const OAUTH_LINK_COOLDOWN_MS = 15_000;

/** Returns a clear ephemeral reply when the user is on cooldown, else records and returns null. */
function cooldownReply(
  res: Response,
  userId: string,
  action: keyof typeof INTERACTION_COOLDOWNS_MS | "oauth-link"
) {
  const cooldownMs =
    action === "oauth-link"
      ? OAUTH_LINK_COOLDOWN_MS
      : INTERACTION_COOLDOWNS_MS[action];
  const remainingMs = cooldownRemainingMs(userId, action, cooldownMs);
  if (remainingMs > 0) {
    const seconds = Math.ceil(remainingMs / 1000);
    return interactionResponse(
      res,
      `Please wait ${seconds} second${seconds === 1 ? "" : "s"} before trying that again.`,
      { ephemeral: true }
    );
  }
  recordCooldown(userId, action);
  return null;
}

export function registerDiscordInteractionRoutes(app: Express) {
  // Real interactions are a few KB; cap the unauthenticated body hard.
  app.post(
    "/api/discord/interactions",
    express.raw({ type: "application/json", limit: "64kb" }),
    async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!verifyDiscordRequest(req, rawBody))
        return res.status(401).json({ error: "invalid interaction signature" });
      let interaction: DiscordInteraction;
      try {
        interaction = JSON.parse(
          rawBody.toString("utf8")
        ) as DiscordInteraction;
      } catch {
        return res.status(400).json({ error: "invalid interaction payload" });
      }
      if (interaction.type === 1) return res.status(200).json({ type: 1 });
      if (
        interaction.application_id &&
        ENV.discordApplicationId &&
        interaction.application_id !== ENV.discordApplicationId
      ) {
        return res
          .status(401)
          .json({ error: "invalid interaction application" });
      }
      // Replay/retry dedupe before any side effect (10-minute in-memory TTL;
      // the summary job's DB idempotency key is the durable guard for digests).
      if (!claimInteractionId(interaction.id)) {
        return interaction.type === 3
          ? componentAcknowledgement(res)
          : interactionResponse(
              res,
              "That request was already received and is being handled.",
              { ephemeral: true }
            );
      }
      // DM-only is the default for every interaction type, buttons included.
      if (!isDirectMessageInteraction(interaction)) return dmOnly(res);

      try {
        const user = interactionUser(interaction);

        if (interaction.type === 5) {
          const match = /^maildm:api-key:(openai|anthropic|nvidia)$/.exec(
            interaction.data?.custom_id ?? ""
          );
          const apiKey = modalValue(interaction);
          if (!match || !apiKey)
            return interactionResponse(
              res,
              "That key form has expired. Run /set-ai-key again.",
              { ephemeral: true }
            );
          const provider = match[1] as ConfigurableProvider;
          const cooled = cooldownReply(res, user.id, "api-key-modal");
          if (cooled) return cooled;
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            // The modal is bound to the provider selected when it was issued;
            // a stale form for another provider must not overwrite that key.
            if (discordUser.activeAiProvider !== provider) {
              return `That key form was for ${provider}, but your selected provider is ${discordUser.activeAiProvider ?? "not set"}. Run /set-ai-key again.`;
            }
            // Validate against the selected model, not just the key: a key
            // that authenticates but cannot use the chosen model would
            // otherwise pass here and fail (paid) on every brief.
            const validation = await getAiAdapter(provider).validateCredential(
              apiKey,
              { model: discordUser.activeModel ?? undefined }
            );
            if (!validation.valid)
              return "The provider could not validate that key. It was not saved. Check the key and try again.";
            const context = {
              purpose: `ai-key:${provider}`,
              ownerId: discordUser.id,
            };
            await upsertAiCredential({
              discordUserId: discordUser.id,
              provider,
              encryptedApiKey: encryptCredential(apiKey, context),
              keyFingerprint: credentialFingerprint(apiKey, context),
            });
            await recordAuditEvent({
              discordUserId: discordUser.id,
              eventType: "ai_key_validated",
              entityType: "ai_credential",
              safeDetail: provider,
            });
            return `Your ${provider} key was validated and stored encrypted. It will not be shown again. Note: it travelled through Discord, so use a scoped key you can rotate.`;
          });
        }

        if (interaction.type === 3) {
          // Ack first (3s window); feedback is best-effort and owner-scoped in SQL.
          componentAcknowledgement(res);
          const match = /^maildm:feedback:(up|down):\d+$/.exec(
            interaction.data?.custom_id ?? ""
          );
          if (match && interaction.message?.id) {
            void recordSummaryFeedback(
              user.id,
              interaction.message.id,
              match[1] as "up" | "down"
            ).catch(() => undefined);
          }
          return;
        }

        if (interaction.type !== 2 || !interaction.data?.name)
          return res.status(400).json({ error: "unsupported interaction" });
        const command = interaction.data.name.toLowerCase();

        if (command === "start" || command === "help") {
          return interactionResponse(
            res,
            "Welcome to MailDM. Try /sample first. Then, in this private DM: 1) use /connect gmail, 2) choose /set-ai-provider and /set-model, 3) use /set-ai-key, and 4) set /set-time. MailDM only reads Gmail messages that are unread and never changes your inbox.",
            { ephemeral: true }
          );
        }
        if (command === "sample")
          return interactionResponse(res, sampleBrief, { ephemeral: true });

        if (command === "set-ai-key") {
          // Must answer with the modal immediately; this is the one DB-light path.
          const discordUser = await requireDiscordUser(user);
          if (
            !discordUser.activeAiProvider ||
            discordUser.activeAiProvider === "compatible"
          ) {
            return interactionResponse(
              res,
              "First choose a provider with /set-ai-provider.",
              { ephemeral: true }
            );
          }
          return modalResponse(
            res,
            `maildm:api-key:${discordUser.activeAiProvider}`,
            "AI key via Discord",
            `${discordUser.activeAiProvider} API key`
          );
        }

        if (command === "connect") {
          const provider = commandOption(interaction, "provider") ?? "gmail";
          if (provider !== "gmail")
            return interactionResponse(
              res,
              "Gmail is the only source enabled right now. Outlook, Slack, and GitHub will be added later.",
              { ephemeral: true }
            );
          const cooled = cooldownReply(res, user.id, "oauth-link");
          if (cooled) return cooled;
          const label = sanitizeLabel(commandOption(interaction, "label"));
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const existing = await listConnectedAccounts(discordUser.id);
            if (existing.length >= MAX_GMAIL_ACCOUNTS_PER_USER) {
              return `You already have ${MAX_GMAIL_ACCOUNTS_PER_USER} Gmail accounts connected, which is the limit. Disconnect one with /disconnect first, or use /reauthorize to repair an existing account.`;
            }
            const url = await createGmailAuthorizationUrl(
              discordUser.id,
              label,
              createOAuthState
            );
            await recordAuditEvent({
              discordUserId: discordUser.id,
              eventType: "gmail_link_started",
              entityType: "connected_account",
              safeDetail: label,
            });
            return `Open this Google link to connect the ${escapeDiscordMarkdown(label)} account. It expires in 15 minutes. Do not share this link with anyone — whoever opens it and confirms links their Gmail to your MailDM account:\n${url}`;
          });
        }

        if (command === "accounts") {
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const accounts = await listConnectedAccounts(discordUser.id);
            if (accounts.length === 0)
              return "No Gmail accounts are connected yet. Use /connect gmail.";
            const lines = accounts.map(
              account =>
                `• #${account.id} · ${escapeDiscordMarkdown(account.label)} — ${escapeDiscordMarkdown(account.accountEmail)} (${account.status})`
            );
            const shown: string[] = [];
            let length = 0;
            for (const line of lines) {
              if (length + line.length + 1 > 1_800) break;
              shown.push(line);
              length += line.length + 1;
            }
            const extra = lines.length - shown.length;
            return (
              shown.join("\n") +
              (extra > 0
                ? `\n…and ${extra} more connected account${extra === 1 ? "" : "s"}.`
                : "")
            );
          });
        }

        if (command === "disconnect" || command === "reauthorize") {
          const accountId = Number(commandOption(interaction, "account_id"));
          if (!Number.isInteger(accountId))
            return interactionResponse(
              res,
              "That Gmail account could not be found.",
              { ephemeral: true }
            );
          if (command === "disconnect") {
            const cooled = cooldownReply(res, user.id, "disconnect");
            if (cooled) return cooled;
          } else {
            const cooled = cooldownReply(res, user.id, "oauth-link");
            if (cooled) return cooled;
          }
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const account = await getGmailAccount(accountId);
            if (!account || account.discordUserId !== discordUser.id)
              return "That Gmail account could not be found.";
            if (command === "reauthorize") {
              const url = await createGmailAuthorizationUrl(
                discordUser.id,
                account.label,
                createOAuthState,
                {
                  expectedAccountEmail: account.accountEmail,
                  expectedConnectedAccountId: account.id,
                }
              );
              await recordAuditEvent({
                discordUserId: discordUser.id,
                eventType: "gmail_reauthorization_started",
                entityType: "connected_account",
                entityId: String(account.id),
              });
              return `Open this Google link to reauthorize ${escapeDiscordMarkdown(account.label)}. It expires in 15 minutes. Do not share this link with anyone:\n${url}`;
            }
            const revoked = await revokeGoogleRefreshToken(
              account.encryptedRefreshToken,
              discordUser.id
            ).catch(() => false);
            await disconnectAccount(discordUser.id, account.id);
            return revoked
              ? `${escapeDiscordMarkdown(account.label)} has been disconnected and its Google access revoked. MailDM will no longer access it.`
              : `${escapeDiscordMarkdown(account.label)} has been removed from MailDM, but Google did not confirm revoking its access. To finish, remove MailDM at https://myaccount.google.com/permissions`;
          });
        }

        if (command === "set-ai-provider") {
          const provider = commandOption(interaction, "provider") ?? "";
          if (!isConfigurableProvider(provider))
            return interactionResponse(
              res,
              "Choose a supported provider: openai, anthropic, or nvidia.",
              { ephemeral: true }
            );
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const models = getRecommendedModels(provider);
            await setAiSelection(discordUser.id, provider, models[0]);
            return `${provider} selected. Recommended default: ${models[0]}. Use /set-model to choose another supported model, then /set-ai-key to add your key privately.`;
          });
        }

        if (command === "set-model") {
          const model = commandOption(interaction, "model") ?? "";
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            if (
              !discordUser.activeAiProvider ||
              discordUser.activeAiProvider === "compatible"
            )
              return "First choose a provider with /set-ai-provider.";
            if (!isRecommendedModel(discordUser.activeAiProvider, model)) {
              return `That is not a recommended ${discordUser.activeAiProvider} model. Use the command picker to select one.`;
            }
            await setAiSelection(
              discordUser.id,
              discordUser.activeAiProvider,
              model
            );
            return `Model selected: ${model}. Use /set-ai-key to add or replace the ${discordUser.activeAiProvider} API key in this DM.`;
          });
        }

        if (command === "set-time") {
          let parsed: { time: string; timezone: string };
          try {
            parsed = scheduleInput(
              commandOption(interaction, "time"),
              commandOption(interaction, "timezone")
            );
          } catch {
            return interactionResponse(
              res,
              "Use a 24-hour time like 08:00 and an IANA timezone like Asia/Kolkata.",
              { ephemeral: true }
            );
          }
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            await configureDailySchedule(
              discordUser.id,
              parsed.time,
              parsed.timezone
            );
            return `Daily delivery is set for ${parsed.time} ${escapeDiscordMarkdown(parsed.timezone)}. MailDM will send “No important unread mail today” when no unread messages qualify.`;
          });
        }

        if (command === "settings") {
          const providerInput = commandOption(interaction, "provider");
          const modelInput = commandOption(interaction, "model");
          const timeInput = commandOption(interaction, "time");
          const timezoneInput = commandOption(interaction, "timezone");
          if (providerInput && !isConfigurableProvider(providerInput)) {
            return interactionResponse(
              res,
              "Choose a supported provider: openai, anthropic, or nvidia.",
              { ephemeral: true }
            );
          }
          if ((timeInput || timezoneInput) && (!timeInput || !timezoneInput)) {
            return interactionResponse(
              res,
              "To update delivery, provide both time and timezone in the same /settings command.",
              { ephemeral: true }
            );
          }
          let parsedSchedule: { time: string; timezone: string } | null = null;
          if (timeInput && timezoneInput) {
            try {
              parsedSchedule = scheduleInput(timeInput, timezoneInput);
            } catch {
              return interactionResponse(
                res,
                "Use a 24-hour time like 08:00 and an IANA timezone like Asia/Kolkata.",
                { ephemeral: true }
              );
            }
          }
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const updates: string[] = [];
            const selectedProvider =
              providerInput ?? discordUser.activeAiProvider;
            if (providerInput && isConfigurableProvider(providerInput)) {
              const nextModel =
                modelInput ?? getRecommendedModels(providerInput)[0];
              if (!isRecommendedModel(providerInput, nextModel))
                return `That is not a recommended ${providerInput} model.`;
              await setAiSelection(discordUser.id, providerInput, nextModel);
              updates.push(`AI: ${providerInput} · ${nextModel}`);
            } else if (modelInput) {
              if (
                !selectedProvider ||
                !isConfigurableProvider(selectedProvider) ||
                !isRecommendedModel(selectedProvider, modelInput)
              ) {
                return "Choose a matching provider and recommended model, or set the provider first.";
              }
              await setAiSelection(
                discordUser.id,
                selectedProvider,
                modelInput
              );
              updates.push(`AI model: ${modelInput}`);
            }
            if (parsedSchedule) {
              await configureDailySchedule(
                discordUser.id,
                parsedSchedule.time,
                parsedSchedule.timezone
              );
              updates.push(
                `Daily delivery: ${parsedSchedule.time} · ${escapeDiscordMarkdown(parsedSchedule.timezone)}`
              );
            }
            if (updates.length > 0) {
              return `**MailDM settings updated**\n${updates.join("\n")}\n\nIf you changed provider or model, run /set-ai-key to validate a key for that provider.`;
            }
            const schedule = await getScheduleByDiscordUserId(discordUser.id);
            const accounts = await listConnectedAccounts(discordUser.id);
            const ai =
              discordUser.activeAiProvider && discordUser.activeModel
                ? `${discordUser.activeAiProvider} · ${discordUser.activeModel}`
                : "Not configured";
            const delivery = schedule
              ? `${schedule.localTime} · ${escapeDiscordMarkdown(schedule.timezone)}`
              : "Not configured";
            return `**Your MailDM settings**\nGmail accounts: ${accounts.length} connected\nAI: ${ai}\nDaily delivery: ${delivery}\n\nUpdate with /set-ai-provider, /set-model, /set-ai-key, or /set-time. Use /accounts to manage Gmail links.`;
          });
        }

        if (command === "summary-now") {
          const cooled = cooldownReply(res, user.id, "summary-now");
          if (cooled) return cooled;
          // Defer before any DB/Gmail/AI work; the per-date job idempotency
          // key in the workflow stops a second brief for the same day.
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            const schedule = await getScheduleByDiscordUserId(discordUser.id);
            if (!schedule)
              return "Set your delivery time first with /set-time. This creates the secure daily schedule MailDM also uses for an on-demand brief.";
            const result = await runDigestForSchedule({
              scheduleId: schedule.id,
              discordUserId: discordUser.id,
              localDate: deliveryDateString(new Date(), schedule.timezone),
              kind: "manual",
              manualRunId: interaction.id,
            });
            if (result.status === "delivered")
              return "Your MailDM brief has been sent by direct message.";
            if (result.status === "failed_permanent")
              return "MailDM could not build a brief: a permanent error needs fixing first (check /settings, then reconnect Gmail or re-enter your AI key).";
            if (result.status === "attempts_exhausted")
              return "MailDM already tried several times and stopped to avoid repeated AI charges. Check /settings, fix the cause, then try again tomorrow or after reconnecting.";
            return "A brief is already being prepared. Check your direct messages shortly.";
          });
        }

        if (command === "delete-my-data") {
          if (commandOption(interaction, "confirm") !== "DELETE") {
            return interactionResponse(
              res,
              "To permanently delete your MailDM Gmail links, encrypted keys, schedules, summaries, and preferences, run /delete-my-data with confirm set to DELETE.",
              { ephemeral: true }
            );
          }
          const cooled = cooldownReply(res, user.id, "delete-my-data");
          if (cooled) return cooled;
          return deferAndEdit(res, interaction, async () => {
            const discordUser = await requireDiscordUser(user);
            // Revoke every Google grant (any account status) before the rows
            // holding the tokens are deleted; report failures honestly.
            const db = await getDb();
            if (!db) throw new Error("Database is unavailable");
            const accounts = await db
              .select({
                id: connectedAccounts.id,
                label: connectedAccounts.label,
                encryptedRefreshToken: connectedAccounts.encryptedRefreshToken,
              })
              .from(connectedAccounts)
              .where(eq(connectedAccounts.discordUserId, discordUser.id));
            let revokeFailures = 0;
            for (const account of accounts) {
              const revoked = await revokeGoogleRefreshToken(
                account.encryptedRefreshToken,
                discordUser.id
              ).catch(() => false);
              if (!revoked) revokeFailures += 1;
            }
            // Unconfirmed pending grants live on oauth_states rows that
            // deletion removes; revoke them at Google first.
            await revokePendingGrantsForUser(discordUser.id).catch(() => 0);
            await recordAuditEvent({
              discordUserId: discordUser.id,
              eventType: "user_data_deleted",
              entityType: "discord_user",
              safeDetail:
                revokeFailures === 0
                  ? "google_revoked"
                  : `google_revoke_failed:${revokeFailures}`,
            });
            await deleteDiscordUserData(user.id);
            const base =
              "Your MailDM data has been permanently deleted: Gmail links, encrypted AI credentials, account metadata, schedules, summary history, and preferences. Briefs already delivered to this Discord DM remain in Discord until you delete them.";
            return revokeFailures === 0
              ? `${base} Google access for ${accounts.length} account${accounts.length === 1 ? "" : "s"} was revoked.`
              : `${base} Google did not confirm revoking access for ${revokeFailures} account${revokeFailures === 1 ? "" : "s"} — remove MailDM at https://myaccount.google.com/permissions to finish.`;
          });
        }

        return interactionResponse(
          res,
          "That MailDM command is not configured yet. Use /help for the available commands.",
          { ephemeral: true }
        );
      } catch (error) {
        console.warn(
          `[Discord] Interaction ${interaction.id} failed: ${error instanceof Error ? error.name : "unknown"}`
        );
        if (res.headersSent) return;
        return interactionResponse(res, genericErrorMessage(error), {
          ephemeral: true,
        });
      }
    }
  );
}
