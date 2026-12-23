import { discordFetch } from "./discord";
import { ENV } from "./env";
import {
  DISCORD_BOT_DM_CONTEXT,
  DISCORD_GUILD_INSTALL,
  getRecommendedModels,
} from "./maildmConfig";

type Choice = { name: string; value: string };
const choices = (values: readonly string[]): Choice[] =>
  values.map(value => ({ name: value, value }));
const modelChoices = () =>
  choices([
    ...getRecommendedModels("openai"),
    ...getRecommendedModels("anthropic"),
    ...getRecommendedModels("nvidia"),
  ]);

// Every command is DM-only: registered for bot-DM context only, guild-installed
// app only, and the interaction handler re-checks context === 1 server-side.
const dmOnly = {
  contexts: [DISCORD_BOT_DM_CONTEXT],
  integration_types: [DISCORD_GUILD_INSTALL],
};

export const discordCommandDefinitions = [
  { name: "start", description: "Start MailDM private onboarding", ...dmOnly },
  {
    name: "sample",
    description: "See a private illustrative MailDM brief",
    ...dmOnly,
  },
  { name: "help", description: "Show MailDM commands", ...dmOnly },
  {
    name: "connect",
    description: "Connect a Gmail account",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "provider",
        description: "Only Gmail is available now",
        required: true,
        choices: [{ name: "Gmail", value: "gmail" }],
      },
      {
        type: 3,
        name: "label",
        description: "A private account label, e.g. Work",
        required: false,
      },
    ],
  },
  { name: "accounts", description: "List connected Gmail accounts", ...dmOnly },
  {
    name: "disconnect",
    description: "Disconnect a Gmail account",
    ...dmOnly,
    options: [
      {
        type: 4,
        name: "account_id",
        description: "ID shown by /accounts",
        required: true,
      },
    ],
  },
  {
    name: "reauthorize",
    description: "Reauthorize a Gmail account",
    ...dmOnly,
    options: [
      {
        type: 4,
        name: "account_id",
        description: "ID shown by /accounts",
        required: true,
      },
    ],
  },
  {
    name: "set-ai-provider",
    description: "Select an AI provider",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "provider",
        description: "Your provider",
        required: true,
        choices: choices(["openai", "anthropic", "nvidia"]),
      },
    ],
  },
  {
    name: "set-model",
    description: "Select a recommended model",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "model",
        description: "A model from your selected provider",
        required: true,
        choices: modelChoices(),
      },
    ],
  },
  {
    name: "set-ai-key",
    description: "Set your selected provider API key",
    ...dmOnly,
  },
  {
    name: "set-time",
    description: "Set daily local delivery time",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "time",
        description: "24-hour time, e.g. 08:00",
        required: true,
      },
      {
        type: 3,
        name: "timezone",
        description: "IANA timezone, e.g. Asia/Kolkata",
        required: true,
      },
    ],
  },
  {
    name: "settings",
    description: "View or update MailDM configuration",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "provider",
        description: "Optional AI provider",
        required: false,
        choices: choices(["openai", "anthropic", "nvidia"]),
      },
      {
        type: 3,
        name: "model",
        description: "Optional recommended model",
        required: false,
        choices: modelChoices(),
      },
      {
        type: 3,
        name: "time",
        description: "Optional 24-hour time, e.g. 08:00",
        required: false,
      },
      {
        type: 3,
        name: "timezone",
        description: "Optional IANA timezone, e.g. Asia/Kolkata",
        required: false,
      },
    ],
  },
  {
    name: "summary-now",
    description: "Create a real Gmail brief now",
    ...dmOnly,
  },
  {
    name: "delete-my-data",
    description: "Permanently delete your MailDM data",
    ...dmOnly,
    options: [
      {
        type: 3,
        name: "confirm",
        description: "Type DELETE to confirm",
        required: true,
      },
    ],
  },
];

export type DiscordCommandRegistrationResult =
  | { ok: true; skipped?: boolean }
  | {
      ok: false;
      reason: "missing_configuration" | "network_error" | "discord_error";
    };

export type DiscordCommandRegistrationConfig = {
  applicationId?: string;
  botToken?: string;
  /** "auto" (default): PUT only when Discord's set differs. "force": always PUT. "off": never. */
  mode?: "auto" | "force" | "off";
};

function registrationMode(
  config: DiscordCommandRegistrationConfig
): "auto" | "force" | "off" {
  if (config.mode) return config.mode;
  // DISCORD_REGISTER_COMMANDS=1 forces a bulk PUT (e.g. after a definition
  // change you want pushed immediately); =0 disables registration entirely.
  // Unset: compare against Discord's current set and PUT only on change, so
  // a plain restart does not bulk-overwrite the global command set.
  if (process.env.DISCORD_REGISTER_COMMANDS === "1") return "force";
  if (process.env.DISCORD_REGISTER_COMMANDS === "0") return "off";
  return "auto";
}

/** Reduce a command (ours or Discord's) to the fields that define behaviour. */
function normalizeCommand(
  command: Record<string, unknown>
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {
    name: command.name,
    description: command.description,
    contexts: command.contexts ?? null,
    integration_types: command.integration_types ?? null,
  };
  if (Array.isArray(command.options) && command.options.length > 0) {
    normalized.options = command.options.map(option => {
      const o = option as Record<string, unknown>;
      const entry: Record<string, unknown> = {
        type: o.type,
        name: o.name,
        description: o.description,
        required: o.required ?? false,
      };
      if (Array.isArray(o.choices) && o.choices.length > 0) {
        entry.choices = o.choices.map(choice => {
          const c = choice as Record<string, unknown>;
          return { name: c.name, value: c.value };
        });
      }
      return entry;
    });
  }
  return normalized;
}

function commandSetsEqual(existing: unknown): boolean {
  if (
    !Array.isArray(existing) ||
    existing.length !== discordCommandDefinitions.length
  )
    return false;
  const byName = new Map(
    existing.map(command => [
      (command as Record<string, unknown>).name,
      command,
    ])
  );
  return discordCommandDefinitions.every(definition => {
    const current = byName.get(definition.name);
    return (
      current !== undefined &&
      JSON.stringify(normalizeCommand(current as Record<string, unknown>)) ===
        JSON.stringify(
          normalizeCommand(definition as unknown as Record<string, unknown>)
        )
    );
  });
}

export async function registerDiscordCommands(
  request: typeof fetch = fetch,
  config: DiscordCommandRegistrationConfig = {}
): Promise<DiscordCommandRegistrationResult> {
  const applicationId = config.applicationId ?? ENV.discordApplicationId;
  const botToken = config.botToken ?? ENV.discordBotToken;
  if (!applicationId || !botToken)
    return { ok: false, reason: "missing_configuration" };
  const mode = registrationMode(config);
  if (mode === "off") return { ok: true, skipped: true };

  const url = `https://discord.com/api/v10/applications/${encodeURIComponent(applicationId)}/commands`;
  const headers = {
    Authorization: `Bot ${botToken}`,
    "Content-Type": "application/json",
  };
  try {
    if (mode === "auto") {
      const existing = await discordFetch(
        url,
        { method: "GET", headers },
        request
      );
      if (
        existing.ok &&
        commandSetsEqual(await existing.json().catch(() => null))
      ) {
        return { ok: true, skipped: true };
      }
      // A failed/unparseable GET falls through to the PUT, which is the
      // operation that actually fixes stale commands.
    }
    // discordFetch: 10s timeout + one retry honouring 429 Retry-After.
    // The bulk PUT is idempotent, so retrying it is safe.
    const response = await discordFetch(
      url,
      {
        method: "PUT",
        headers,
        body: JSON.stringify(discordCommandDefinitions),
      },
      request
    );
    if (!response.ok) {
      let code: unknown;
      try {
        code = ((await response.clone().json()) as { code?: unknown }).code;
      } catch {
        code = undefined;
      }
      console.warn(
        `[Discord] Command registration returned HTTP ${response.status}${typeof code === "number" ? ` (code ${code})` : ""}; the server will continue running.`
      );
      return { ok: false, reason: "discord_error" };
    }
    return { ok: true };
  } catch {
    console.warn(
      "[Discord] Command registration was unavailable; the server will continue running."
    );
    return { ok: false, reason: "network_error" };
  }
}
