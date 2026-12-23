import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import express from "express";
import type { Express, Request, Response as ExpressResponse } from "express";
import {
  connectedAccounts,
  discordUsers,
  oauthStates,
} from "../drizzle/schema";
import { getDb } from "./db";
import { ENV } from "./env";
import {
  GMAIL_READONLY_SCOPE,
  GOOGLE_AUTHORIZATION_URL,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
} from "./maildmConfig";
import { decryptCredential, encryptCredential, sha256 } from "./maildmCrypto";
import * as maildmDb from "./maildmDb";
import { MaildmError } from "./maildmTypes";

const { consumeOAuthState, getGmailAccount, upsertGmailAccount } = maildmDb;

/**
 * Optional DB capabilities (owned by the DB package). Peeking at a state
 * without burning it is required: the callback must stash a pending grant
 * on the still-unconsumed row, so without a peek the flow fails closed
 * rather than storing anything on the callback GET. Finding the previous
 * grant by email enables revoking it when re-linking.
 */
type OAuthStateRow = {
  id: number;
  discordUserId: number;
  provider: string;
  requestedLabel: string;
  redirectUri: string;
  expiresAt: Date;
  consumedAt?: Date | null;
  expectedAccountEmail?: string | null;
  expectedConnectedAccountId?: number | null;
  pendingEncryptedRefreshToken?: string | null;
  pendingAccountEmail?: string | null;
  confirmTokenHash?: string | null;
  confirmExpiresAt?: Date | null;
};
const optionalDb = maildmDb as unknown as {
  getOAuthState?: (stateHash: string) => Promise<OAuthStateRow | null>;
  peekOAuthState?: (stateHash: string) => Promise<OAuthStateRow | null>;
  getGmailAccountByEmail?: (
    discordUserId: number,
    accountEmail: string
  ) => Promise<{
    id: number;
    discordUserId: number;
    encryptedRefreshToken: string;
  } | null>;
  disconnectAccount?: (
    discordUserId: number,
    accountId: number
  ) => Promise<boolean>;
};

/** Hard cap on Gmail accounts per Discord user (abuse / prompt-cost bound). */
export const MAX_GMAIL_ACCOUNTS_PER_USER = 5;
/** How long the confirmation page's POST token stays valid. */
export const OAUTH_CONFIRM_WINDOW_MS = 10 * 60 * 1000;

const FETCH_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

export const sleep = (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms));

/** Exponential backoff with jitter, honouring Retry-After when present. */
export function backoffMs(
  attempt: number,
  retryAfterHeader?: string | null
): number {
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0)
    return Math.min(retryAfter * 1000, 30_000);
  return Math.min(250 * 2 ** attempt, 4_000) + Math.floor(Math.random() * 100);
}

/**
 * Read a JSON response with a hard size cap. Provider responses are not
 * trusted to be small: a crafted mailbox message or a broken upstream must
 * not be able to exhaust memory before our own truncation runs.
 */
export async function readJsonCapped<T>(
  response: Response,
  maxBytes: number
): Promise<T> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new MaildmError(
      "Provider response exceeded the size cap",
      "permanent",
      "response_too_large",
      response.status
    );
  }
  if (!response.body) return (await response.json()) as T;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new MaildmError(
        "Provider response exceeded the size cap",
        "permanent",
        "response_too_large",
        response.status
      );
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

/** fetch with timeout; network/timeout failures classify as transient. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  safeCode: string
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new MaildmError(
      "Network request to Google failed",
      "transient",
      safeCode
    );
  }
}

type GoogleErrorBody = {
  error?:
    | string
    | {
        code?: number;
        message?: string;
        status?: string;
        errors?: Array<{ reason?: string }>;
      };
  error_description?: string;
};

/**
 * Classify a Google OAuth/Gmail error response. Only `invalid_grant`
 * (revoked/expired refresh token) is "reauth"; quota and 5xx/network are
 * retryable and must never sideline an account as needing reauthorization.
 */
export function classifyGoogleHttpError(
  status: number,
  body: GoogleErrorBody | null,
  context: string
): MaildmError {
  const oauthError = typeof body?.error === "string" ? body.error : undefined;
  const apiError = typeof body?.error === "object" ? body.error : undefined;
  const reasons = (apiError?.errors ?? []).map(entry => entry.reason ?? "");
  if (oauthError === "invalid_grant") {
    return new MaildmError(
      "Google grant is no longer valid",
      "reauth",
      `${context}_invalid_grant`,
      status
    );
  }
  if (
    status === 429 ||
    reasons.some(reason =>
      /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded/i.test(
        reason
      )
    ) ||
    apiError?.status === "RESOURCE_EXHAUSTED"
  ) {
    return new MaildmError(
      "Google quota or rate limit reached",
      "quota",
      `${context}_quota`,
      status
    );
  }
  if (status >= 500 || status === 408) {
    return new MaildmError(
      `Google request failed with ${status}`,
      "transient",
      `${context}_http_${status}`,
      status
    );
  }
  // invalid_client / redirect_uri_mismatch / insufficient scope etc. are
  // configuration or consent problems: retrying unchanged will not help,
  // and they are not the user's grant expiring.
  return new MaildmError(
    `Google request failed with ${status}`,
    "permanent",
    `${context}_http_${status}`,
    status
  );
}

async function googleErrorFrom(
  response: Response,
  context: string
): Promise<MaildmError> {
  let body: GoogleErrorBody | null = null;
  try {
    body = await readJsonCapped<GoogleErrorBody>(response, 64 * 1024);
  } catch {
    body = null;
  }
  return classifyGoogleHttpError(response.status, body, context);
}

/**
 * The granted scope set must be exactly {gmail.readonly}. Anything broader
 * (e.g. a previously granted write scope folded in) or missing is rejected:
 * "read-only" is an enforced invariant, not a request-time intention.
 */
export function isExactlyReadonlyScope(
  scope: string | undefined | null
): boolean {
  if (!scope) return false;
  const granted = scope.split(/\s+/).filter(Boolean);
  return granted.length === 1 && granted[0] === GMAIL_READONLY_SCOPE;
}

/**
 * PKCE verifier derived from the raw state secret via HMAC with the server
 * credential key. The verifier itself is never stored or sent in the
 * authorization URL (only its S256 challenge is), an intercepted code
 * cannot be redeemed without the state + server key, and no extra DB
 * column is needed. Rotating CREDENTIAL_ENCRYPTION_KEY invalidates
 * in-flight (≤15 min) links, which then fail closed and can be restarted.
 */
export function pkceVerifierForState(state: string): string {
  const key = Buffer.from(ENV.credentialEncryptionKey, "base64");
  if (key.length !== 32) throw new Error("Google OAuth is not configured yet");
  return createHmac("sha256", key)
    .update(`maildm-pkce-v1:${state}`)
    .digest("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export type GmailOAuthStateInput = {
  stateHash: string;
  discordUserId: number;
  provider: "gmail";
  requestedLabel: string;
  redirectUri: string;
  expiresAt: Date;
  /** Reauthorize pinning: callback must reject any other Google account. */
  expectedAccountEmail?: string;
  expectedConnectedAccountId?: number;
};

export async function createGmailAuthorizationUrl(
  discordUserId: number,
  label: string,
  createState: (input: GmailOAuthStateInput) => Promise<void>,
  options: {
    expectedAccountEmail?: string;
    expectedConnectedAccountId?: number;
  } = {}
) {
  if (
    !ENV.googleClientId ||
    !ENV.googleClientSecret ||
    !ENV.googleRedirectUri
  ) {
    throw new Error("Google OAuth is not configured yet");
  }
  let redirect: URL;
  try {
    redirect = new URL(ENV.googleRedirectUri);
  } catch {
    throw new Error("Google OAuth is not configured yet");
  }
  const isLocalhost =
    redirect.hostname === "localhost" || redirect.hostname === "127.0.0.1";
  if (
    redirect.protocol !== "https:" &&
    !(isLocalhost && redirect.protocol === "http:")
  ) {
    throw new Error("Google OAuth is not configured yet");
  }
  const expectedAccountEmail =
    options.expectedAccountEmail?.trim().toLowerCase() || undefined;
  const state =
    crypto.randomUUID().replaceAll("-", "") +
    crypto.randomUUID().replaceAll("-", "");
  // Fail before minting state if PKCE cannot be derived (missing key).
  const codeChallenge = pkceChallenge(pkceVerifierForState(state));
  await createState({
    stateHash: sha256(state),
    discordUserId,
    provider: "gmail",
    requestedLabel: label,
    redirectUri: ENV.googleRedirectUri,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    ...(expectedAccountEmail ? { expectedAccountEmail } : {}),
    ...(options.expectedConnectedAccountId
      ? { expectedConnectedAccountId: options.expectedConnectedAccountId }
      : {}),
  });
  const params = new URLSearchParams({
    client_id: ENV.googleClientId,
    redirect_uri: ENV.googleRedirectUri,
    response_type: "code",
    scope: GMAIL_READONLY_SCOPE,
    access_type: "offline",
    // select_account: multi-session users pick the intended mailbox;
    // consent: always mint a fresh refresh token. Deliberately no
    // include_granted_scopes — previously granted broader scopes must
    // never be folded into this token.
    prompt: "consent select_account",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
  });
  if (expectedAccountEmail) params.set("login_hint", expectedAccountEmail);
  return `${GOOGLE_AUTHORIZATION_URL}?${params.toString()}`;
}

type GoogleTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
};

async function exchangeGoogleCode(
  code: string,
  state: string
): Promise<{ accessToken: string; refreshToken: string; scope?: string }> {
  const response = await fetchWithTimeout(
    GOOGLE_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: ENV.googleClientId,
        client_secret: ENV.googleClientSecret,
        redirect_uri: ENV.googleRedirectUri,
        grant_type: "authorization_code",
        code_verifier: pkceVerifierForState(state),
      }),
    },
    "google_exchange_network"
  );
  if (!response.ok) throw await googleErrorFrom(response, "google_exchange");
  const payload = await readJsonCapped<GoogleTokenResponse>(
    response,
    64 * 1024
  );
  if (!payload.access_token || !payload.refresh_token) {
    throw new MaildmError(
      "Google did not return a refresh token",
      "permanent",
      "google_no_refresh_token"
    );
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    scope: payload.scope,
  };
}

/**
 * Identity from Gmail users/me/profile, which gmail.readonly covers —
 * not the OIDC userinfo endpoint, which needs an identity scope we
 * deliberately do not request.
 */
export async function getGmailProfileEmail(
  accessToken: string
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchWithTimeout(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      { headers: { Authorization: `Bearer ${accessToken}` } },
      "gmail_profile_network"
    );
    if (response.ok) {
      const profile = await readJsonCapped<{ emailAddress?: string }>(
        response,
        64 * 1024
      );
      const email = profile.emailAddress?.trim().toLowerCase() ?? "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new MaildmError(
          "Gmail profile did not return an email address",
          "permanent",
          "gmail_profile_no_email"
        );
      }
      return email;
    }
    const error = await googleErrorFrom(response, "gmail_profile");
    if (!error.retryable || attempt >= MAX_ATTEMPTS - 1) throw error;
    await sleep(backoffMs(attempt, response.headers.get("retry-after")));
  }
}

/** Revoke a raw Google token (refresh or access). Already-invalid counts as revoked. */
export async function revokeGoogleToken(rawToken: string): Promise<boolean> {
  if (!rawToken) return false;
  try {
    const response = await fetch(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: rawToken }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return response.ok || response.status === 400;
  } catch {
    return false;
  }
}

/**
 * Decrypt a stored Gmail refresh token, AAD-bound to its owner when the
 * owner is known. Legacy rows (v1 payloads, or v2 written without a
 * context — descriptor `maildm:v2:unbound`) fall back to an unbound
 * decrypt and report `legacy: true`; the next store of that grant
 * (re-link / reauthorize confirmation, which always encrypts bound)
 * re-encrypts it bound, so legacy rows migrate without a flag day.
 * A v2 payload bound to a *different* owner/purpose is never accepted
 * through the fallback: that is exactly the transplant AAD exists to stop,
 * and decryptCredential() without a context would otherwise happily read
 * it via its stored descriptor.
 */
export function decryptGmailRefreshToken(
  encryptedRefreshToken: string,
  ownerId?: number
): { raw: string; legacy: boolean } {
  if (ownerId !== undefined) {
    try {
      return {
        raw: decryptCredential(encryptedRefreshToken, {
          purpose: "gmail-refresh-token",
          ownerId,
        }),
        legacy: false,
      };
    } catch {
      const segments = encryptedRefreshToken.split(".");
      const descriptor =
        segments[0] === "v2" && segments.length === 6
          ? Buffer.from(segments[2], "base64url").toString("utf8")
          : null;
      const isLegacy =
        segments[0] === "v1" || descriptor === "maildm:v2:unbound";
      if (!isLegacy) {
        throw new MaildmError(
          "Stored Gmail credential does not belong to this owner",
          "permanent",
          "gmail_credential_owner_mismatch"
        );
      }
      return { raw: decryptCredential(encryptedRefreshToken), legacy: true };
    }
  }
  return { raw: decryptCredential(encryptedRefreshToken), legacy: false };
}

export async function revokeGoogleRefreshToken(
  encryptedRefreshToken: string,
  ownerId?: number
): Promise<boolean> {
  let raw: string;
  try {
    raw = decryptGmailRefreshToken(encryptedRefreshToken, ownerId).raw;
  } catch {
    return false;
  }
  return revokeGoogleToken(raw);
}

function redirectNoStore(res: ExpressResponse, path: string) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  return res.redirect(path);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Self-contained result/confirmation page: no scripts, no external assets. */
function sendOAuthPage(
  res: ExpressResponse,
  status: number,
  title: string,
  bodyHtml: string
) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  );
  return res
    .status(status)
    .type("html")
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${escapeHtml(title)} — MailDM</title>` +
        `<style>body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:34rem;padding:0 1rem;line-height:1.5}` +
        `button{font-size:1rem;padding:.6rem 1.2rem;margin-right:.6rem;cursor:pointer}` +
        `.warn{border:1px solid #b45309;padding:.8rem 1rem;border-radius:.5rem}</style></head>` +
        `<body><h1>${escapeHtml(title)}</h1>${bodyHtml}</body></html>`
    );
}

async function requiredDb() {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable");
  return db;
}

const PENDING_CLEAR = {
  pendingEncryptedRefreshToken: null,
  pendingAccountEmail: null,
  confirmTokenHash: null,
  confirmExpiresAt: null,
} as const;

/**
 * Atomically claim a pending grant for confirm/deny/expire: exactly one
 * caller clears the pending columns (and burns the state), so a grant can
 * never be both linked and revoked, or linked twice.
 */
async function claimPendingGrant(
  row: OAuthStateRow,
  options: { requireUnexpiredConfirm?: boolean } = {}
): Promise<boolean> {
  if (!row.confirmTokenHash) return false;
  const db = await requiredDb();
  const conditions = [
    eq(oauthStates.id, row.id),
    isNull(oauthStates.consumedAt),
    eq(oauthStates.confirmTokenHash, row.confirmTokenHash),
  ];
  if (options.requireUnexpiredConfirm)
    conditions.push(gt(oauthStates.confirmExpiresAt, new Date()));
  const update = await db
    .update(oauthStates)
    .set({ consumedAt: new Date(), ...PENDING_CLEAR })
    .where(and(...conditions));
  return update[0].affectedRows === 1;
}

/** Claim + revoke a pending grant that will not be linked. Best effort. */
async function revokePendingGrant(row: OAuthStateRow): Promise<boolean> {
  // Capture before claiming: the claim clears these columns.
  const pendingEncryptedRefreshToken = row.pendingEncryptedRefreshToken;
  if (!pendingEncryptedRefreshToken) return false;
  const claimed = await claimPendingGrant(row).catch(() => false);
  if (!claimed) return false;
  return revokeGoogleRefreshToken(
    pendingEncryptedRefreshToken,
    row.discordUserId
  ).catch(() => false);
}

/**
 * Revoke pending grants whose confirmation window has passed. Called
 * opportunistically (throttled) from the OAuth routes; the scheduler
 * should also call it periodically so expiry revocation does not depend
 * on OAuth traffic. Returns how many grants were revoked.
 */
export async function revokeExpiredPendingGrants(
  now: Date = new Date()
): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = (await db
    .select()
    .from(oauthStates)
    .where(
      and(
        isNotNull(oauthStates.pendingEncryptedRefreshToken),
        lt(oauthStates.confirmExpiresAt, now)
      )
    )
    .limit(20)) as OAuthStateRow[];
  let revoked = 0;
  for (const row of rows) {
    if (await revokePendingGrant(row)) revoked += 1;
  }
  return revoked;
}

/** Revoke every pending (unconfirmed) grant for one user, e.g. delete-my-data. */
export async function revokePendingGrantsForUser(
  discordUserId: number
): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = (await db
    .select()
    .from(oauthStates)
    .where(
      and(
        eq(oauthStates.discordUserId, discordUserId),
        isNotNull(oauthStates.pendingEncryptedRefreshToken)
      )
    )
    .limit(20)) as OAuthStateRow[];
  let revoked = 0;
  for (const row of rows) {
    if (await revokePendingGrant(row)) revoked += 1;
  }
  return revoked;
}

let lastPendingSweepAt = 0;
async function sweepExpiredPendingGrantsThrottled(): Promise<void> {
  if (Date.now() - lastPendingSweepAt < 60_000) return;
  lastPendingSweepAt = Date.now();
  await revokeExpiredPendingGrants().catch(() => 0);
}

async function gmailAccountCapState(
  discordUserId: number,
  accountEmail: string
): Promise<{ count: number; alreadyLinked: boolean }> {
  const db = await requiredDb();
  const rows = await db
    .select({ accountEmail: connectedAccounts.accountEmail })
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.discordUserId, discordUserId),
        eq(connectedAccounts.provider, "gmail")
      )
    );
  return {
    count: rows.length,
    alreadyLinked: rows.some(
      row => row.accountEmail.toLowerCase() === accountEmail
    ),
  };
}

async function discordSnowflakeFor(
  discordUserId: number
): Promise<string | null> {
  try {
    const db = await requiredDb();
    const rows = await db
      .select({ discordUserId: discordUsers.discordUserId })
      .from(discordUsers)
      .where(eq(discordUsers.id, discordUserId))
      .limit(1);
    return rows[0]?.discordUserId ?? null;
  } catch {
    return null;
  }
}

function capReachedPage(res: ExpressResponse) {
  return sendOAuthPage(
    res,
    403,
    "Gmail account limit reached",
    `<p>MailDM allows at most ${MAX_GMAIL_ACCOUNTS_PER_USER} Gmail accounts per Discord user, and that limit is already reached. Nothing was linked and the Google grant was revoked.</p>` +
      `<p>Disconnect an account with <code>/disconnect</code> in your MailDM direct message, then run <code>/connect gmail</code> again. To repair an existing account, use <code>/reauthorize</code> instead.</p>`
  );
}

export function registerGmailOAuthRoutes(app: Express) {
  app.get(
    "/api/auth/google/callback",
    async (req: Request, res: ExpressResponse) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const stateValue =
        typeof req.query.state === "string" ? req.query.state : "";
      const oauthError =
        typeof req.query.error === "string" ? req.query.error : "";
      if (!stateValue || !ENV.googleRedirectUri)
        return redirectNoStore(res, "/oauth/error");
      const stateHash = sha256(stateValue);
      await sweepExpiredPendingGrantsThrottled();

      let tokens: {
        accessToken: string;
        refreshToken: string;
        scope?: string;
      } | null = null;
      try {
        // Peek, never consume, on the GET: account-linking CSRF means this
        // request may be a victim completing consent for an attacker's
        // link. Nothing is stored here — the grant is stashed as pending
        // and only the confirmation POST below may link it.
        const peek = optionalDb.getOAuthState ?? optionalDb.peekOAuthState;
        if (!peek) return redirectNoStore(res, "/oauth/error");
        const state = await peek(stateHash);
        if (!state) return redirectNoStore(res, "/oauth/error");

        // User denied consent (or Google errored): burn the state (and
        // revoke any pending grant) so the link cannot be replayed.
        if (oauthError || !code) {
          if (state.pendingEncryptedRefreshToken)
            await revokePendingGrant(state);
          else await consumeOAuthState(stateHash).catch(() => null);
          return redirectNoStore(res, "/oauth/error");
        }

        if (state.pendingEncryptedRefreshToken) {
          // A grant is already awaiting confirmation for this link. Do not
          // exchange another code; the pending grant expires (and is
          // revoked) on its own if never confirmed.
          if (
            state.confirmExpiresAt &&
            new Date(state.confirmExpiresAt) <= new Date()
          ) {
            await revokePendingGrant(state);
          }
          return sendOAuthPage(
            res,
            409,
            "Confirmation already pending",
            `<p>This link already completed Google sign-in and is waiting for confirmation on the page shown then. Nothing new was linked.</p>` +
              `<p>If you lost that page, wait for it to expire and run <code>/connect gmail</code> again in your MailDM direct message.</p>`
          );
        }
        if (
          state.provider !== "gmail" ||
          state.redirectUri !== ENV.googleRedirectUri ||
          state.consumedAt ||
          new Date(state.expiresAt) <= new Date()
        ) {
          return redirectNoStore(res, "/oauth/error");
        }

        tokens = await exchangeGoogleCode(code, stateValue);

        if (!isExactlyReadonlyScope(tokens.scope)) {
          // Broader (or unknown) grant than the read-only promise: revoke it
          // immediately, burn the state, store nothing.
          await revokeGoogleToken(tokens.refreshToken);
          tokens = null;
          await consumeOAuthState(stateHash).catch(() => null);
          return redirectNoStore(res, "/oauth/error");
        }

        const accountEmail = await getGmailProfileEmail(tokens.accessToken);

        const expectedEmail = state.expectedAccountEmail?.trim().toLowerCase();
        if (expectedEmail && expectedEmail !== accountEmail) {
          // Reauthorize consented with a different mailbox than the one being
          // repaired: do not silently link a second account under its label.
          await revokeGoogleToken(tokens.refreshToken);
          tokens = null;
          await consumeOAuthState(stateHash).catch(() => null);
          return redirectNoStore(res, "/oauth/error");
        }

        const cap = await gmailAccountCapState(
          state.discordUserId,
          accountEmail
        );
        if (!cap.alreadyLinked && cap.count >= MAX_GMAIL_ACCOUNTS_PER_USER) {
          await revokeGoogleToken(tokens.refreshToken);
          tokens = null;
          await consumeOAuthState(stateHash).catch(() => null);
          return capReachedPage(res);
        }

        // Stash the grant as pending, encrypted and AAD-bound to the owner.
        // The confirm token is shown only on the page rendered below (to
        // whoever just completed Google consent); only its hash is stored.
        // expiresAt is extended to the confirm deadline so state cleanup
        // cannot delete the row out from under a live confirmation.
        const confirmToken = randomBytes(32).toString("base64url");
        const confirmExpiresAt = new Date(Date.now() + OAUTH_CONFIRM_WINDOW_MS);
        const db = await requiredDb();
        const stashed = await db
          .update(oauthStates)
          .set({
            pendingEncryptedRefreshToken: encryptCredential(
              tokens.refreshToken,
              { purpose: "gmail-refresh-token", ownerId: state.discordUserId }
            ),
            pendingAccountEmail: accountEmail,
            confirmTokenHash: sha256(confirmToken),
            confirmExpiresAt,
            expiresAt: confirmExpiresAt,
          })
          .where(
            and(
              eq(oauthStates.id, state.id),
              isNull(oauthStates.consumedAt),
              isNull(oauthStates.pendingEncryptedRefreshToken),
              gt(oauthStates.expiresAt, new Date())
            )
          );
        if (stashed[0].affectedRows !== 1) {
          await revokeGoogleToken(tokens.refreshToken);
          tokens = null;
          return redirectNoStore(res, "/oauth/error");
        }
        tokens = null; // Pending row now owns the grant; expiry/deny revokes it.

        const snowflake = await discordSnowflakeFor(state.discordUserId);
        const discordIdLabel = snowflake
          ? `Discord user ID <strong>${escapeHtml(snowflake)}</strong>`
          : `MailDM account #${state.discordUserId}`;
        return sendOAuthPage(
          res,
          200,
          "Confirm Gmail link",
          `<p>You are about to link the Gmail account <strong>${escapeHtml(accountEmail)}</strong> ` +
            `(label “${escapeHtml(state.requestedLabel)}”) to ${discordIdLabel} in MailDM. ` +
            `MailDM will get read-only access to unread mail in that inbox.</p>` +
            `<p class="warn"><strong>Only confirm if you started this yourself</strong> from a direct message with MailDM, ` +
            `and the Discord user ID above is yours. If someone sent you this link, choose “Do not link” — ` +
            `confirming would give their MailDM briefs access to your mail. Do not share this page or link with anyone.</p>` +
            `<form method="post" action="/api/auth/google/confirm">` +
            `<input type="hidden" name="confirm_token" value="${escapeHtml(confirmToken)}">` +
            `<button type="submit" name="action" value="confirm">Link this Gmail account</button>` +
            `<button type="submit" name="action" value="deny">Do not link</button>` +
            `</form>` +
            `<p>This confirmation expires in 10 minutes. If it expires or you choose “Do not link”, the Google grant is revoked and nothing is stored.</p>`
        );
      } catch {
        // A minted-but-unstored grant must not linger at Google.
        if (tokens)
          await revokeGoogleToken(tokens.refreshToken).catch(() => false);
        return redirectNoStore(res, "/oauth/error");
      }
    }
  );

  app.post(
    "/api/auth/google/confirm",
    express.urlencoded({ extended: false, limit: "4kb" }),
    async (req: Request, res: ExpressResponse) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const confirmToken =
        typeof body.confirm_token === "string" ? body.confirm_token : "";
      const action = typeof body.action === "string" ? body.action : "";
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(confirmToken))
        return redirectNoStore(res, "/oauth/error");
      await sweepExpiredPendingGrantsThrottled();

      let pendingRaw: string | null = null;
      let stored = false;
      try {
        const db = await requiredDb();
        const rows = (await db
          .select()
          .from(oauthStates)
          .where(eq(oauthStates.confirmTokenHash, sha256(confirmToken)))
          .limit(1)) as OAuthStateRow[];
        const state = rows[0];
        if (
          !state ||
          state.provider !== "gmail" ||
          state.redirectUri !== ENV.googleRedirectUri ||
          state.consumedAt ||
          !state.pendingEncryptedRefreshToken ||
          !state.pendingAccountEmail
        ) {
          return redirectNoStore(res, "/oauth/error");
        }
        const accountEmail = state.pendingAccountEmail;
        const pendingEncryptedRefreshToken = state.pendingEncryptedRefreshToken;

        if (action === "deny") {
          await revokePendingGrant(state);
          return sendOAuthPage(
            res,
            200,
            "Nothing was linked",
            `<p>The Gmail account <strong>${escapeHtml(accountEmail)}</strong> was not linked to MailDM, and the Google grant was revoked.</p>`
          );
        }
        if (action !== "confirm") return redirectNoStore(res, "/oauth/error");

        if (
          !state.confirmExpiresAt ||
          new Date(state.confirmExpiresAt) <= new Date()
        ) {
          await revokePendingGrant(state);
          return sendOAuthPage(
            res,
            410,
            "Confirmation expired",
            `<p>This confirmation expired, so nothing was linked and the Google grant was revoked. Run <code>/connect gmail</code> again in your MailDM direct message if you still want to link <strong>${escapeHtml(accountEmail)}</strong>.</p>`
          );
        }

        const cap = await gmailAccountCapState(
          state.discordUserId,
          accountEmail
        );
        if (!cap.alreadyLinked && cap.count >= MAX_GMAIL_ACCOUNTS_PER_USER) {
          await revokePendingGrant(state);
          return capReachedPage(res);
        }

        // Find the grant this link replaces, so it can be revoked after the
        // new one is safely stored (grants must not accumulate at Google).
        let previousEncryptedRefreshToken: string | null = null;
        if (state.expectedConnectedAccountId) {
          const previous = await getGmailAccount(
            state.expectedConnectedAccountId
          ).catch(() => null);
          if (
            previous &&
            previous.discordUserId === state.discordUserId &&
            previous.accountEmail === accountEmail
          ) {
            previousEncryptedRefreshToken = previous.encryptedRefreshToken;
          }
        } else if (optionalDb.getGmailAccountByEmail) {
          const previous = await optionalDb
            .getGmailAccountByEmail(state.discordUserId, accountEmail)
            .catch(() => null);
          if (previous && previous.discordUserId === state.discordUserId) {
            previousEncryptedRefreshToken = previous.encryptedRefreshToken;
          }
        }

        // Atomic single-use claim is the replay fence for the confirm POST.
        if (
          !(await claimPendingGrant(state, { requireUnexpiredConfirm: true }))
        ) {
          return redirectNoStore(res, "/oauth/error");
        }

        pendingRaw = decryptGmailRefreshToken(
          // Captured pre-claim above via accountEmail's sibling field; the
          // claim cleared the columns on the row.
          pendingEncryptedRefreshToken,
          state.discordUserId
        ).raw;

        const storedAccount = await upsertGmailAccount({
          discordUserId: state.discordUserId,
          accountEmail,
          label: state.requestedLabel,
          // AAD-bound to this owner/purpose (crypto v2). Storing here also
          // re-encrypts any legacy unbound grant bound (see
          // decryptGmailRefreshToken).
          encryptedRefreshToken: encryptCredential(pendingRaw, {
            purpose: "gmail-refresh-token",
            ownerId: state.discordUserId,
          }),
          // Access tokens are short-lived and re-minted per fetch; storing
          // one only widens the at-rest credential surface.
          encryptedAccessToken: null,
          tokenExpiresAt: null,
          grantedScopes: GMAIL_READONLY_SCOPE,
        });
        stored = true;

        // Post-store cap enforcement: two pending confirmations can both
        // pass the pre-check at count 4 and land at 6. If this link pushed
        // the user over the cap, undo it (delete + revoke) so the final
        // state is always within the limit.
        if (!cap.alreadyLinked) {
          const after = await gmailAccountCapState(
            state.discordUserId,
            accountEmail
          ).catch(() => null);
          if (
            after &&
            after.count > MAX_GMAIL_ACCOUNTS_PER_USER &&
            storedAccount?.id &&
            optionalDb.disconnectAccount
          ) {
            await optionalDb
              .disconnectAccount(state.discordUserId, storedAccount.id)
              .catch(() => false);
            await revokeGoogleToken(pendingRaw).catch(() => false);
            return capReachedPage(res);
          }
        }

        if (previousEncryptedRefreshToken) {
          let previousRaw: string | null = null;
          try {
            previousRaw = decryptGmailRefreshToken(
              previousEncryptedRefreshToken,
              state.discordUserId
            ).raw;
          } catch {
            previousRaw = null;
          }
          if (previousRaw && previousRaw !== pendingRaw) {
            await revokeGoogleToken(previousRaw).catch(() => false);
          }
        }
        return sendOAuthPage(
          res,
          200,
          "Gmail linked",
          `<p><strong>${escapeHtml(accountEmail)}</strong> is now linked to MailDM with read-only access. You can close this tab and return to Discord.</p>`
        );
      } catch {
        // Claimed but unstored: revoke rather than leave a live grant.
        if (pendingRaw && !stored)
          await revokeGoogleToken(pendingRaw).catch(() => false);
        return redirectNoStore(res, "/oauth/error");
      }
    }
  );
}

export async function refreshGoogleAccessToken(
  encryptedRefreshToken: string,
  ownerId?: number
): Promise<string> {
  let refreshToken: string;
  try {
    // AAD-checked against the owner when known; legacy unbound rows fall
    // back and are re-encrypted bound on their next store (re-link).
    refreshToken = decryptGmailRefreshToken(encryptedRefreshToken, ownerId).raw;
  } catch {
    throw new MaildmError(
      "Stored Gmail credential cannot be decrypted",
      "permanent",
      "gmail_credential_undecryptable"
    );
  }
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchWithTimeout(
      GOOGLE_TOKEN_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: ENV.googleClientId,
          client_secret: ENV.googleClientSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }),
      },
      "google_refresh_network"
    ).catch((error: unknown) => {
      if (
        error instanceof MaildmError &&
        error.retryable &&
        attempt < MAX_ATTEMPTS - 1
      )
        return null;
      throw error;
    });
    if (!response) {
      await sleep(backoffMs(attempt));
      continue;
    }
    if (!response.ok) {
      const error = await googleErrorFrom(response, "google_refresh");
      if (!error.retryable || attempt >= MAX_ATTEMPTS - 1) throw error;
      await sleep(backoffMs(attempt, response.headers.get("retry-after")));
      continue;
    }
    const payload = await readJsonCapped<GoogleTokenResponse>(
      response,
      64 * 1024
    );
    if (!payload.access_token) {
      throw new MaildmError(
        "Google token refresh returned no access token",
        "transient",
        "google_refresh_no_token"
      );
    }
    // Refresh responses may omit scope (unchanged grant); when present it
    // must still be exactly read-only.
    if (payload.scope !== undefined && !isExactlyReadonlyScope(payload.scope)) {
      throw new MaildmError(
        "Google grant is broader than gmail.readonly",
        "permanent",
        "google_scope_not_readonly"
      );
    }
    return payload.access_token;
  }
}
