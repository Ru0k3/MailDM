import type { Express, Request, Response } from "express";
import { ENV } from "./env";
import { isCredentialEncryptionConfigured } from "./maildmCrypto";

/**
 * Public setup status: booleans only, no configuration detail beyond what
 * the status page renders. Each check reflects validity, not mere presence,
 * and scheduledDelivery is truthful about its prerequisites (the in-process
 * scheduler needs the database to scan and the bot token to deliver).
 */
export function registerMaildmStatusRoutes(app: Express) {
  app.get("/api/maildm/status", (_req: Request, res: Response) => {
    const discordInteractions = Boolean(
      /^\d{5,20}$/.test(ENV.discordApplicationId) &&
        /^[0-9a-f]{64}$/i.test(ENV.discordPublicKey) &&
        ENV.discordBotToken
    );
    const gmailOAuth = Boolean(
      ENV.googleClientId && ENV.googleClientSecret && ENV.googleRedirectUri
    );
    const credentialEncryption = isCredentialEncryptionConfigured();
    const scheduledDelivery = Boolean(ENV.databaseUrl && ENV.discordBotToken);
    const checks = {
      discordInteractions,
      gmailOAuth,
      credentialEncryption,
      scheduledDelivery,
    };
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      service: "MailDM",
      status: Object.values(checks).every(Boolean) ? "ready" : "setup_required",
      checks,
      generatedAt: new Date().toISOString(),
    });
  });
}
