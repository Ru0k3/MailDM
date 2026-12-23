import "dotenv/config";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "./db";
import { registerDiscordCommands } from "./discordCommandRegistration";
import { registerDiscordInteractionRoutes } from "./discordRoutes";
import { ENV, validateEnv } from "./env";
import { registerGmailOAuthRoutes } from "./gmailOAuth";
import { safeErrorCode } from "./maildmTypes";
import { createCachedPing, createFixedWindowLimiter } from "./rateLimit";
import { startScheduler } from "./scheduler";
import { registerMaildmStatusRoutes } from "./statusRoutes";

// Fail closed: a misconfigured deploy dies here with named variables,
// instead of half-working per request.
validateEnv();

const app = express();
app.disable("x-powered-by");
// Proxy hops to trust for X-Forwarded-For, so req.ip is the real client
// for rate limiting. TRUST_PROXY env, default 1 (one TLS-terminating
// host); set TRUST_PROXY=0 when exposed directly, or the exact hop count
// when more proxies sit in front — trusting hops that do not exist lets a
// client spoof X-Forwarded-For and mint unlimited rate-limit identities.
app.set("trust proxy", ENV.trustProxy);

// --- Security headers -------------------------------------------------------
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  );
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      // React inline styles + Google Fonts stylesheet (client/index.html).
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ")
  );
  if (ENV.isProduction) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }
  next();
});

// --- Rate limit: simple in-memory fixed windows ------------------------------
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 300;
/**
 * Discord interactions are exempt from the per-IP limit: every interaction
 * for every user arrives from Discord's own egress IPs, so a per-IP cap
 * throttles all users together once the bot grows. They are not unguarded —
 * the Ed25519 signature check rejects forged payloads and per-user
 * cooldowns bound real work — so only a high global cap applies, as a
 * backstop against a flood (signed or not) exhausting the process.
 */
const DISCORD_GLOBAL_MAX_PER_WINDOW = 3_000;
const HEALTHZ_MAX_PER_WINDOW = 120;
const limiter = createFixedWindowLimiter(RATE_WINDOW_MS);
app.use("/api", (req: Request, res: Response, next: NextFunction) => {
  const allowed =
    req.path === "/discord/interactions"
      ? limiter.allow("discord:global", DISCORD_GLOBAL_MAX_PER_WINDOW)
      : limiter.allow(`ip:${req.ip ?? "unknown"}`, RATE_MAX_PER_WINDOW);
  if (!allowed) {
    return res.status(429).json({ error: "rate_limited" });
  }
  return next();
});

// --- Health -----------------------------------------------------------------
// The DB ping is cached for 5s (and concurrent checks share one ping), and
// the endpoint is rate-limited per IP, so health-check traffic can never
// become a database query flood. Cache-Control stays no-store: clients
// always get a fresh HTTP response, only the ping itself is cached.
const pingDb = createCachedPing(5_000, async () => {
  const db = await getDb();
  if (!db) return false;
  await Promise.race([
    db.execute(sql`select 1`),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("db_ping_timeout")), 2_000)
    ),
  ]);
  return true;
});
app.get("/healthz", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  if (
    !limiter.allow(`healthz:${req.ip ?? "unknown"}`, HEALTHZ_MAX_PER_WINDOW)
  ) {
    return res.status(429).json({ error: "rate_limited" });
  }
  const up = await pingDb();
  return res.status(up ? 200 : 503).json({ ok: up, db: up ? "up" : "down" });
});

// --- Product routes -----------------------------------------------------------
// Discord interactions register their own raw-body parser (signature check
// needs the exact bytes), so they mount before the JSON body parser.
registerDiscordInteractionRoutes(app);
registerGmailOAuthRoutes(app);
registerMaildmStatusRoutes(app);

// Discord payloads and OAuth callbacks are small; cap everything else hard.
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ limit: "256kb", extended: true }));

app.use("/api", (_req: Request, res: Response) =>
  res.status(404).json({ error: "not_found" })
);

// --- Client -------------------------------------------------------------------
async function mountClient(server: ReturnType<typeof createServer>) {
  if (!ENV.isProduction) {
    // Dev: Vite middleware with HMR. Dynamic import so production never loads
    // the dev-only vite package.
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.resolve(import.meta.dirname, "..", "vite.config.ts"),
      server: { middlewareMode: true, hmr: { server } },
      appType: "custom",
    });
    app.use(vite.middlewares);
    app.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const template = fs.readFileSync(
          path.resolve(import.meta.dirname, "..", "client", "index.html"),
          "utf-8"
        );
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(html);
      } catch (error) {
        vite.ssrFixStacktrace(error as Error);
        next(error);
      }
    });
    return;
  }

  // Production: serve the built client. dist/index.js sits beside dist/public.
  const publicDir = path.resolve(import.meta.dirname, "public");
  app.use(express.static(publicDir, { index: false, maxAge: "1h" }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    return res.sendFile(path.join(publicDir, "index.html"));
  });
}

async function start() {
  const server = createServer(app);
  await mountClient(server);

  // --- Error handler (no stack traces or internals to clients) -----------------
  app.use(
    (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status: unknown }).status) || 500
          : 500;
      // Safe code only: a full error object/message can embed connection
      // URLs, tokens, or user content, and logs outlive the request.
      if (status >= 500)
        console.error(
          `[Server] Unhandled error: ${safeErrorCode(error, "internal_error")} (status ${status})`
        );
      if (!res.headersSent) {
        res.status(status).json({
          error: status === 413 ? "payload_too_large" : "internal_error",
        });
      }
    }
  );

  const stopScheduler = startScheduler();
  void registerDiscordCommands();

  // Exact PORT, no fallback: silently drifting to PORT+1 breaks the Discord
  // interactions endpoint and OAuth redirect the host was configured with.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(ENV.port, () => resolve());
  });
  console.log(`MailDM server running on port ${ENV.port} (${ENV.nodeEnv})`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] ${signal} received, shutting down`);
    stopScheduler();
    server.close(() => {
      void closeDb().finally(() => process.exit(0));
    });
    // Don't let a hung connection block shutdown forever.
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch(error => {
  // validateEnv's message names variables, never values, and is the one
  // startup error an operator must see in full to fix the deploy. Anything
  // else logs a safe code only (messages can embed URLs/credentials).
  if (
    error instanceof Error &&
    error.message.startsWith("Invalid MailDM configuration")
  ) {
    console.error(`[Server] Failed to start: ${error.message}`);
  } else {
    console.error(
      `[Server] Failed to start: ${safeErrorCode(error, "startup_failed")}`
    );
  }
  process.exit(1);
});
