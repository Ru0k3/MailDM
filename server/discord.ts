import { createPublicKey, randomUUID, verify } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Request, Response as ExpressResponse } from "express";
import { discordUsers } from "../drizzle/schema";
import { getDb } from "./db";
import { ENV } from "./env";
import { DISCORD_BOT_DM_CONTEXT, SUMMARY_LIMITS } from "./maildmConfig";

const DISCORD_API = "https://discord.com/api/v10";
const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
const DISCORD_FETCH_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_MS = 10_000;
// Message flags: SUPPRESS_EMBEDS | EPHEMERAL.
const FLAG_SUPPRESS_EMBEDS = 4;
const FLAG_EPHEMERAL = 64;

export type DiscordInteraction = {
  id: string;
  application_id?: string;
  type: number;
  token: string;
  /** 0=guild, 1=bot DM, 2=private channel (group DM / other user's DM). */
  context?: number;
  guild_id?: string;
  channel_id?: string;
  message?: { id?: string };
  member?: {
    user?: {
      id: string;
      username?: string;
      global_name?: string;
      bot?: boolean;
    };
  };
  user?: { id: string; username?: string; global_name?: string; bot?: boolean };
  data?: {
    name?: string;
    custom_id?: string;
    options?: Array<{ name: string; value?: string | number | boolean }>;
  };
};

export class DiscordApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number
  ) {
    super(message);
    this.name = "DiscordApiError";
  }
}

/** The user closed DMs / blocked the bot (403, code 50007). Terminal per user, not retryable. */
export class DiscordDmClosedError extends DiscordApiError {
  constructor() {
    super(
      "Discord DM is closed for this user (403): they must open a DM with MailDM or unblock it",
      403,
      50007
    );
    this.name = "DiscordDmClosedError";
  }
}

// --- Signature verification -------------------------------------------------

function discordPublicKey(publicKeyHex: string) {
  if (!/^[0-9a-f]{64}$/i.test(publicKeyHex))
    throw new Error("Discord public key is not configured");
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  return createPublicKey({
    key: Buffer.concat([spkiPrefix, Buffer.from(publicKeyHex, "hex")]),
    format: "der",
    type: "spki",
  });
}

export function verifyDiscordPayload(input: {
  publicKeyHex: string;
  timestamp: string;
  signatureHex: string;
  rawBody: Buffer;
  nowMs?: number;
}): boolean {
  const {
    publicKeyHex,
    timestamp,
    signatureHex,
    rawBody,
    nowMs = Date.now(),
  } = input;
  if (!/^\d{1,20}$/.test(timestamp) || !/^[0-9a-f]{128}$/i.test(signatureHex))
    return false;
  const age = Math.abs(nowMs - Number(timestamp) * 1000);
  if (!Number.isFinite(age) || age > SIGNATURE_MAX_AGE_MS) return false;
  try {
    return verify(
      null,
      Buffer.concat([Buffer.from(timestamp), rawBody]),
      discordPublicKey(publicKeyHex),
      Buffer.from(signatureHex, "hex")
    );
  } catch {
    return false;
  }
}

export function verifyDiscordRequest(req: Request, rawBody: Buffer): boolean {
  return verifyDiscordPayload({
    publicKeyHex: ENV.discordPublicKey,
    timestamp: req.header("x-signature-timestamp") ?? "",
    signatureHex: req.header("x-signature-ed25519") ?? "",
    rawBody,
  });
}

// --- Replay dedupe + per-user cooldowns (in-memory, single process) ---------

const SEEN_INTERACTION_TTL_MS = 10 * 60 * 1000;
const SEEN_INTERACTION_MAX = 10_000;
const seenInteractions = new Map<string, number>();

/**
 * Claim an interaction id before dispatch. Returns false when this id was
 * already seen inside the TTL (Discord retry or replay of a captured signed
 * payload), so the caller must ack without re-executing side effects.
 */
export function claimInteractionId(id: string, nowMs = Date.now()): boolean {
  if (!id) return false;
  for (const [seenId, expiresAt] of seenInteractions) {
    if (expiresAt <= nowMs) seenInteractions.delete(seenId);
    else break; // insertion order = expiry order
  }
  if (seenInteractions.has(id)) return false;
  seenInteractions.set(id, nowMs + SEEN_INTERACTION_TTL_MS);
  while (seenInteractions.size > SEEN_INTERACTION_MAX) {
    const oldest = seenInteractions.keys().next().value;
    if (oldest === undefined) break;
    seenInteractions.delete(oldest);
  }
  return true;
}

const cooldowns = new Map<string, number>();

/** Milliseconds left on this user's cooldown for `action`, or 0 when allowed. */
export function cooldownRemainingMs(
  userId: string,
  action: string,
  cooldownMs: number,
  nowMs = Date.now()
): number {
  const last = cooldowns.get(`${action}:${userId}`);
  if (last === undefined) return 0;
  return Math.max(0, last + cooldownMs - nowMs);
}

export function recordCooldown(
  userId: string,
  action: string,
  nowMs = Date.now()
): void {
  if (cooldowns.size > 10_000) {
    for (const [key, at] of cooldowns)
      if (nowMs - at > 10 * 60 * 1000) cooldowns.delete(key);
  }
  cooldowns.set(`${action}:${userId}`, nowMs);
}

/** Test hook: clear dedupe/cooldown/channel state between cases. */
export function resetDiscordInteractionStateForTests(): void {
  seenInteractions.clear();
  cooldowns.clear();
  dmChannelCache.clear();
}

// --- Interaction helpers ----------------------------------------------------

export function commandOption(
  interaction: DiscordInteraction,
  name: string
): string | undefined {
  const value = interaction.data?.options?.find(
    option => option.name === name
  )?.value;
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;
}

export function interactionUser(interaction: DiscordInteraction) {
  const user = interaction.user ?? interaction.member?.user;
  if (!user?.id || !/^\d{5,20}$/.test(user.id) || user.bot)
    throw new Error("Discord interaction is missing a user");
  return {
    id: user.id,
    displayName: user.global_name ?? user.username ?? null,
  };
}

/** DM-only means a bot DM specifically — not a guild, not a group DM. */
export function isDirectMessageInteraction(
  interaction: DiscordInteraction
): boolean {
  return (
    interaction.context === DISCORD_BOT_DM_CONTEXT && !interaction.guild_id
  );
}

/**
 * Neutralise Discord markdown/mentions in email- or model-derived text so a
 * crafted subject cannot render as bot-authored formatting or ping anyone.
 * (allowed_mentions:{parse:[]} is also set on every outbound message.)
 */
export function escapeDiscordMarkdown(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/([`*_~|>#])/g, "\\$1")
    .replace(/@(everyone|here)\b/g, "@\u200b$1")
    .replace(/<(@[!&]?|#)/g, "<\u200b$1");
}

function truncateContent(content: string): string {
  const max = SUMMARY_LIMITS.maxDiscordMessageCharacters;
  return content.length <= max
    ? content
    : `${content.slice(0, max - 1).trimEnd()}…`;
}

/** Every outbound message: no mention parsing, no link embeds, length-capped. */
function messageData(content: string, ephemeral: boolean) {
  return {
    content: truncateContent(content),
    allowed_mentions: { parse: [] as string[] },
    flags: FLAG_SUPPRESS_EMBEDS | (ephemeral ? FLAG_EPHEMERAL : 0),
  };
}

export function interactionResponse(
  res: ExpressResponse,
  content: string,
  options: { ephemeral?: boolean } = {}
) {
  // Ephemeral by default: MailDM replies carry account/key/OAuth detail.
  return res
    .status(200)
    .json({ type: 4, data: messageData(content, options.ephemeral !== false) });
}

/** Ack within Discord's 3s window; the real answer edits @original later. */
export function deferredInteractionResponse(
  res: ExpressResponse,
  options: { ephemeral?: boolean } = {}
) {
  return res.status(200).json({
    type: 5,
    data: options.ephemeral === false ? undefined : { flags: FLAG_EPHEMERAL },
  });
}

export function componentAcknowledgement(res: ExpressResponse) {
  return res.status(200).json({ type: 6 });
}

// --- Discord API client: timeout, one 429-aware retry -----------------------

async function retryAfterMs(response: Response): Promise<number> {
  const header = Number(response.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0)
    return Math.min(header * 1000, MAX_RETRY_AFTER_MS);
  try {
    const body = (await response.clone().json()) as { retry_after?: number };
    if (typeof body.retry_after === "number" && body.retry_after > 0) {
      return Math.min(body.retry_after * 1000, MAX_RETRY_AFTER_MS);
    }
  } catch {
    // No JSON body; fall through to the default pause.
  }
  return 1_000;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * fetch with a hard timeout and exactly one retry on 429 (honouring
 * Retry-After/retry_after) or a network/timeout failure. Callers that POST
 * messages send an enforce_nonce so a retry cannot double-deliver.
 */
export async function discordFetch(
  url: string,
  init: RequestInit,
  request: typeof fetch = fetch
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await request(url, {
        ...init,
        signal: AbortSignal.timeout(DISCORD_FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      if (attempt >= 1) throw error;
      await sleep(500);
      continue;
    }
    if (response.status !== 429 || attempt >= 1) return response;
    await sleep(await retryAfterMs(response));
  }
}

async function discordError(
  response: Response,
  what: string
): Promise<DiscordApiError> {
  let code: number | undefined;
  try {
    code = ((await response.clone().json()) as { code?: number }).code;
  } catch {
    // Non-JSON error body; status alone is enough.
  }
  if (response.status === 403 && code === 50007)
    return new DiscordDmClosedError();
  return new DiscordApiError(
    `Discord ${what} failed with ${response.status}`,
    response.status,
    code
  );
}

/** Edit the deferred/original interaction response (not the deprecated POST-after-defer). */
export async function sendDiscordInteractionFollowup(
  interactionToken: string,
  content: string,
  options: { request?: typeof fetch; applicationId?: string } = {}
) {
  const applicationId = options.applicationId ?? ENV.discordApplicationId;
  if (!applicationId)
    throw new Error("Discord application ID is not configured");
  const response = await discordFetch(
    `${DISCORD_API}/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interactionToken)}/messages/@original`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(messageData(content, false)),
    },
    options.request
  );
  if (!response.ok) throw await discordError(response, "interaction follow-up");
}

// --- Direct messages: reuse the DM channel ----------------------------------

const dmChannelCache = new Map<string, string>();

async function storedDmChannelId(
  discordUserId: string
): Promise<string | null> {
  try {
    const db = await getDb();
    if (!db) return null;
    const rows = await db
      .select({ dmChannelId: discordUsers.dmChannelId })
      .from(discordUsers)
      .where(eq(discordUsers.discordUserId, discordUserId))
      .limit(1);
    return rows[0]?.dmChannelId ?? null;
  } catch {
    return null; // Channel reuse is an optimisation; never block delivery on it.
  }
}

async function rememberDmChannelId(
  discordUserId: string,
  channelId: string | null
): Promise<void> {
  if (channelId) dmChannelCache.set(discordUserId, channelId);
  else dmChannelCache.delete(discordUserId);
  try {
    const db = await getDb();
    if (db) {
      await db
        .update(discordUsers)
        .set({ dmChannelId: channelId })
        .where(eq(discordUsers.discordUserId, discordUserId));
    }
  } catch {
    // Best effort persistence; the in-memory cache still reuses the channel.
  }
}

export async function sendDiscordDirectMessage(
  discordUserId: string,
  content: string,
  options: {
    components?: unknown[];
    dmChannelId?: string | null;
    nonce?: string;
    request?: typeof fetch;
    botToken?: string;
  } = {}
): Promise<{ deliveryId: string; dmChannelId: string }> {
  if (!/^\d{5,20}$/.test(discordUserId))
    throw new Error("Discord user id is invalid");
  const botToken = options.botToken ?? ENV.discordBotToken;
  if (!botToken) throw new Error("Discord bot token is not configured");
  const headers = {
    Authorization: `Bot ${botToken}`,
    "Content-Type": "application/json",
  };
  const request = options.request;

  const createChannel = async (): Promise<string> => {
    const response = await discordFetch(
      `${DISCORD_API}/users/@me/channels`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ recipient_id: discordUserId }),
      },
      request
    );
    if (!response.ok) throw await discordError(response, "DM channel request");
    const channel = (await response.json()) as { id?: string };
    if (!channel.id || !/^\d{5,20}$/.test(channel.id))
      throw new Error("Discord DM channel was not returned");
    await rememberDmChannelId(discordUserId, channel.id);
    return channel.id;
  };

  const postMessage = async (channelId: string): Promise<Response> =>
    discordFetch(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...messageData(content, false),
          components: options.components,
          // Idempotent delivery: a retried POST with the same nonce is
          // deduped by Discord. Digest sends pass a deterministic
          // job-derived nonce (see digestNonce in maildmWorkflow) so a
          // whole-job retry cannot double-deliver; the random default is
          // only for one-off sends with no job identity.
          nonce: options.nonce
            ? options.nonce.slice(0, 25)
            : randomUUID().replaceAll("-", "").slice(0, 25),
          enforce_nonce: true,
        }),
      },
      request
    );

  let channelId =
    options.dmChannelId ??
    dmChannelCache.get(discordUserId) ??
    (await storedDmChannelId(discordUserId));
  if (channelId) dmChannelCache.set(discordUserId, channelId);
  else channelId = await createChannel();

  let messageResponse = await postMessage(channelId);
  if (messageResponse.status === 404) {
    // Cached/stored channel is gone; forget it and open a fresh DM once.
    await rememberDmChannelId(discordUserId, null);
    channelId = await createChannel();
    messageResponse = await postMessage(channelId);
  }
  if (!messageResponse.ok)
    throw await discordError(messageResponse, "message delivery");
  const message = (await messageResponse.json()) as { id?: string };
  if (!message.id)
    throw new Error("Discord did not return a message identifier");
  return { deliveryId: message.id, dmChannelId: channelId };
}
