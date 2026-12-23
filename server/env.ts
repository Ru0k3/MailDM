/**
 * MailDM's own configuration. Identity is Discord-based and there is no web
 * login, so the only secrets are Discord, Google OAuth, the database, and the
 * credential-encryption key.
 *
 * `ENV` is read lazily from process.env so tests/tooling can import modules
 * without a full deployment config; `validateEnv()` is the fail-closed boot
 * check called by server/index.ts before anything listens.
 */
export const ENV = {
  get discordApplicationId() {
    return process.env.DISCORD_APPLICATION_ID ?? "";
  },
  get discordPublicKey() {
    return process.env.DISCORD_PUBLIC_KEY ?? "";
  },
  get discordBotToken() {
    return process.env.DISCORD_BOT_TOKEN ?? "";
  },
  get googleClientId() {
    return process.env.GOOGLE_CLIENT_ID ?? "";
  },
  get googleClientSecret() {
    return process.env.GOOGLE_CLIENT_SECRET ?? "";
  },
  get googleRedirectUri() {
    return process.env.GOOGLE_REDIRECT_URI ?? "";
  },
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  get credentialEncryptionKey() {
    return process.env.CREDENTIAL_ENCRYPTION_KEY ?? "";
  },
  /** Previous key during rotation; old ciphertexts still decrypt with it. */
  get credentialEncryptionKeyPrevious() {
    return process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS ?? "";
  },
  get nodeEnv() {
    return process.env.NODE_ENV || "development";
  },
  /**
   * Proxy hops to trust for X-Forwarded-For (Express `trust proxy`).
   * Default 1: the usual single TLS-terminating host in front of the app,
   * so req.ip is the real client for rate limiting. Set TRUST_PROXY=0 when
   * the app is exposed directly (a spoofed X-Forwarded-For would otherwise
   * let one client mint unlimited rate-limit identities), or to the exact
   * hop count when more proxies sit in front. validateEnv rejects values
   * that are not an integer in 0..10; this getter falls back to 1.
   */
  get trustProxy() {
    const raw = process.env.TRUST_PROXY;
    if (raw === undefined || raw.trim() === "") return 1;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10 ? parsed : 1;
  },
  get isProduction() {
    return this.nodeEnv === "production";
  },
  get port() {
    return Number(process.env.PORT ?? "3000");
  },
};

function isUrl(value: string, protocols: string[]) {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * Canonical base64 for exactly 32 bytes — the same strict shape
 * maildmCrypto's parseKey enforces at use time. Node's base64 decoder
 * silently ignores junk characters and missing padding, so a typo'd key
 * could otherwise pass a length check here and then fail (or worse,
 * silently become a different key) on first decrypt. Checking the raw
 * value, untrimmed, keeps boot validation and runtime behaviour identical.
 */
function isCanonicalBase64Key(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const decoded = Buffer.from(value, "base64");
  return decoded.length === 32 && decoded.toString("base64") === value;
}

/**
 * Fail closed at boot: collect every configuration problem and throw one
 * clear error naming the variables (never their values), so a misconfigured
 * deploy dies immediately instead of failing per-request.
 */
export function validateEnv(): void {
  const problems: string[] = [];
  const require_ = (name: string, value: string) => {
    if (!value.trim()) problems.push(`${name} is required`);
    return value.trim();
  };

  const appId = require_("DISCORD_APPLICATION_ID", ENV.discordApplicationId);
  if (appId && !/^\d{5,}$/.test(appId)) {
    problems.push(
      "DISCORD_APPLICATION_ID must be the numeric Discord application id"
    );
  }
  require_("DISCORD_BOT_TOKEN", ENV.discordBotToken);
  const publicKey = require_("DISCORD_PUBLIC_KEY", ENV.discordPublicKey);
  // Ed25519 public key, hex-encoded: exactly 32 bytes = 64 hex chars.
  if (publicKey && !/^[0-9a-fA-F]{64}$/.test(publicKey)) {
    problems.push(
      "DISCORD_PUBLIC_KEY must be 64 hex characters (the Discord application's Ed25519 public key)"
    );
  }

  require_("GOOGLE_CLIENT_ID", ENV.googleClientId);
  require_("GOOGLE_CLIENT_SECRET", ENV.googleClientSecret);
  const redirectUri = require_("GOOGLE_REDIRECT_URI", ENV.googleRedirectUri);
  if (redirectUri && !isUrl(redirectUri, ["https:", "http:"])) {
    problems.push("GOOGLE_REDIRECT_URI must be a valid http(s) URL");
  } else if (
    redirectUri &&
    ENV.isProduction &&
    !isUrl(redirectUri, ["https:"])
  ) {
    // The OAuth callback carries the authorization code; over plain http in
    // production anyone on the path can steal it. http stays allowed in
    // development/test for localhost callbacks.
    problems.push(
      "GOOGLE_REDIRECT_URI must use https:// in production (http is only allowed outside production)"
    );
  }

  const databaseUrl = require_("DATABASE_URL", ENV.databaseUrl);
  if (databaseUrl && !isUrl(databaseUrl, ["mysql:", "mysql2:"])) {
    problems.push("DATABASE_URL must be a mysql:// connection URL");
  }

  const encryptionKey = require_(
    "CREDENTIAL_ENCRYPTION_KEY",
    ENV.credentialEncryptionKey
  );
  if (encryptionKey && !isCanonicalBase64Key(ENV.credentialEncryptionKey)) {
    problems.push(
      "CREDENTIAL_ENCRYPTION_KEY must be canonical base64 that decodes to exactly 32 bytes (generate one with: openssl rand -base64 32)"
    );
  }
  // Optional, but when set it must be a real key: a malformed previous key
  // otherwise only surfaces when an old ciphertext fails to decrypt.
  if (
    ENV.credentialEncryptionKeyPrevious &&
    !isCanonicalBase64Key(ENV.credentialEncryptionKeyPrevious)
  ) {
    problems.push(
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS must be canonical base64 that decodes to exactly 32 bytes when set"
    );
  }

  if (!Number.isInteger(ENV.port) || ENV.port < 1 || ENV.port > 65535) {
    problems.push("PORT must be an integer between 1 and 65535");
  }
  const trustProxyRaw = process.env.TRUST_PROXY;
  if (trustProxyRaw !== undefined && trustProxyRaw.trim() !== "") {
    const parsed = Number(trustProxyRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10) {
      problems.push(
        "TRUST_PROXY must be an integer between 0 and 10 (proxy hops to trust; 0 = exposed directly, 1 = one TLS-terminating host)"
      );
    }
  }
  if (!["development", "test", "production"].includes(ENV.nodeEnv)) {
    // NODE_ENV is not a secret, so naming the bad value makes the fix
    // obvious; strip non-printables so it cannot forge extra log lines.
    const shown = ENV.nodeEnv.replace(/[^\x20-\x7e]/g, "?").slice(0, 32);
    problems.push(
      `NODE_ENV must be development, test, or production; got "${shown}"`
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Invalid MailDM configuration:\n- ${problems.join("\n- ")}`
    );
  }
}
