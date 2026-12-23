import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

// Deterministic, obviously-fake configuration so the default suite never
// depends on a developer's real .env (and never talks to a real service:
// every network call in the tests is mocked). Live credential checks are
// separate: server/credentials.live.test.ts only runs with LIVE_TESTS=1,
// and real values already in the environment win over these defaults so
// that opt-in run checks the operator's actual credentials.
const testEnv = {
  NODE_ENV: "test",
  DISCORD_APPLICATION_ID:
    process.env.DISCORD_APPLICATION_ID ?? "123456789012345678",
  DISCORD_PUBLIC_KEY: process.env.DISCORD_PUBLIC_KEY ?? "a".repeat(64),
  DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN ?? "test-discord-bot-token",
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id",
  GOOGLE_CLIENT_SECRET:
    process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret",
  GOOGLE_REDIRECT_URI:
    process.env.GOOGLE_REDIRECT_URI ??
    "https://maildm.example.com/api/auth/google/callback",
  DATABASE_URL:
    process.env.DATABASE_URL ??
    "mysql://maildm:maildm@127.0.0.1:3306/maildm_test",
  // 32 zero bytes, base64 — a valid shape for the crypto tests, not a secret.
  CREDENTIAL_ENCRYPTION_KEY:
    process.env.CREDENTIAL_ENCRYPTION_KEY ??
    Buffer.alloc(32).toString("base64"),
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL ?? "https://maildm.example.com",
  PORT: process.env.PORT ?? "3000",
};

export default defineConfig({
  root: templateRoot,
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
    },
  },
  test: {
    environment: "node",
    include: ["server/**/*.test.ts", "server/**/*.spec.ts"],
    env: testEnv,
    coverage: {
      provider: "v8",
      // Count every server module, not just the ones a test happened to
      // import, so the number cannot be inflated by omission.
      all: true,
      include: ["server/**/*.ts"],
      exclude: [
        "server/**/*.test.ts",
        "server/**/*.spec.ts",
        // Boot entrypoint: validates env, binds a port, installs signal
        // handlers and starts the scheduler on import. Exercised by the
        // Docker/CI smoke path, not unit tests.
        "server/index.ts",
      ],
      reporter: ["text", "json-summary", "lcov"],
      reportOnFailure: true,
      reportsDirectory: "./coverage",
      thresholds: {
        // Floor = measured coverage minus ~2 points. Raise it when
        // coverage rises; never lower it to make a red build green.
        // Measured 2026-12-24: 96.1 lines/statements, 89.6 branches,
        // 99.5 functions (server/index.ts excluded, see above).
        lines: 94,
        functions: 97,
        branches: 87,
        statements: 94,
      },
    },
  },
});
