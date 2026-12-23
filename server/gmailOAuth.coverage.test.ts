import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeOAuthState: vi.fn(),
  getGmailAccount: vi.fn(),
  upsertGmailAccount: vi.fn(),
  getOAuthState: vi.fn(),
  stateRows: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
}));

vi.mock("./maildmDb", () => ({
  consumeOAuthState: mocks.consumeOAuthState,
  getGmailAccount: mocks.getGmailAccount,
  upsertGmailAccount: mocks.upsertGmailAccount,
  getOAuthState: mocks.getOAuthState,
  peekOAuthState: undefined,
  getGmailAccountByEmail: undefined,
}));
vi.mock("./db", async () => {
  const { connectedAccounts, oauthStates } = await import("../drizzle/schema");
  return {
    getDb: async () => ({
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const rows =
              table === oauthStates
                ? mocks.stateRows
                : table === connectedAccounts
                  ? []
                  : [{ discordUserId: "123456789012345678" }];
            return Object.assign(Promise.resolve(rows), {
              limit: async (n: number) => rows.slice(0, n),
            });
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            mocks.updates.push(values);
            if (table === oauthStates && mocks.stateRows[0])
              Object.assign(mocks.stateRows[0], values);
            return [{ affectedRows: 1 }];
          },
        }),
      }),
    }),
  };
});

import { encryptCredential } from "./maildmCrypto";
import { GMAIL_READONLY_SCOPE } from "./maildmConfig";
import {
  backoffMs,
  classifyGoogleHttpError,
  createGmailAuthorizationUrl,
  fetchWithTimeout,
  getGmailProfileEmail,
  isExactlyReadonlyScope,
  pkceChallenge,
  pkceVerifierForState,
  readJsonCapped,
  refreshGoogleAccessToken,
  registerGmailOAuthRoutes,
  revokeGoogleRefreshToken,
  revokeGoogleToken,
} from "./gmailOAuth";

const originalFetch = globalThis.fetch;
const savedEnv = {
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI,
};

beforeEach(() => {
  for (const mock of Object.values(mocks))
    if (typeof mock === "function") mock.mockReset();
  mocks.stateRows = [];
  mocks.updates = [];
  process.env.GOOGLE_CLIENT_ID = "client-id";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_REDIRECT_URI =
    "https://maildm.example.com/api/auth/google/callback";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const json = (
  payload: unknown,
  status = 200,
  headers: Record<string, string> = {}
) => new Response(JSON.stringify(payload), { status, headers });

describe("Google error classification + backoff", () => {
  it("only invalid_grant is reauth; quota/5xx retryable; other 4xx permanent", () => {
    expect(
      classifyGoogleHttpError(400, { error: "invalid_grant" }, "google_refresh")
    ).toMatchObject({
      kind: "reauth",
      retryable: false,
    });
    expect(classifyGoogleHttpError(429, null, "gmail")).toMatchObject({
      kind: "quota",
      retryable: true,
    });
    expect(
      classifyGoogleHttpError(
        403,
        { error: { errors: [{ reason: "rateLimitExceeded" }] } },
        "gmail"
      )
    ).toMatchObject({ kind: "quota" });
    expect(classifyGoogleHttpError(503, null, "gmail")).toMatchObject({
      kind: "transient",
    });
    expect(classifyGoogleHttpError(408, null, "gmail")).toMatchObject({
      kind: "transient",
    });
    expect(
      classifyGoogleHttpError(401, { error: "invalid_client" }, "gmail")
    ).toMatchObject({
      kind: "permanent",
    });
  });

  it("backoff honours Retry-After (capped) and otherwise grows exponentially", () => {
    expect(backoffMs(0, "2")).toBe(2_000);
    expect(backoffMs(0, "9999")).toBe(30_000);
    expect(backoffMs(0, null)).toBeGreaterThanOrEqual(250);
    expect(backoffMs(10, null)).toBeLessThanOrEqual(4_100);
    expect(backoffMs(1, "bogus")).toBeGreaterThanOrEqual(500);
  });

  it("scope must be exactly gmail.readonly", () => {
    expect(isExactlyReadonlyScope(GMAIL_READONLY_SCOPE)).toBe(true);
    expect(
      isExactlyReadonlyScope(
        `${GMAIL_READONLY_SCOPE} https://www.googleapis.com/auth/gmail.modify`
      )
    ).toBe(false);
    expect(isExactlyReadonlyScope("")).toBe(false);
    expect(isExactlyReadonlyScope(undefined)).toBe(false);
    expect(isExactlyReadonlyScope(null)).toBe(false);
  });
});

describe("readJsonCapped / fetchWithTimeout", () => {
  it("parses small JSON and rejects oversize declared or streamed bodies", async () => {
    await expect(readJsonCapped(json({ ok: true }), 1024)).resolves.toEqual({
      ok: true,
    });
    await expect(
      readJsonCapped(
        json({ big: "x".repeat(100) }, 200, { "content-length": "99999" }),
        1024
      )
    ).rejects.toMatchObject({ safeCode: "response_too_large" });
    await expect(
      readJsonCapped(json({ big: "x".repeat(500) }), 64)
    ).rejects.toMatchObject({
      safeCode: "response_too_large",
    });
  });

  it("network failures classify as transient with the caller's safe code", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("down")) as typeof fetch;
    await expect(
      fetchWithTimeout("https://example.com", {}, "google_network")
    ).rejects.toMatchObject({
      kind: "transient",
      safeCode: "google_network",
    });
  });
});

describe("authorization URL + PKCE", () => {
  it("mints a state-bound PKCE URL with exactly the readonly scope", async () => {
    const createState = vi.fn().mockResolvedValue(undefined);
    const url = new URL(
      await createGmailAuthorizationUrl(42, "Work", createState, {
        expectedAccountEmail: " User@Example.com ",
        expectedConnectedAccountId: 7,
      })
    );
    expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("login_hint")).toBe("user@example.com");
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
    const state = url.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(32);
    // The challenge in the URL is the S256 of the state-derived verifier;
    // the verifier itself never appears.
    expect(url.searchParams.get("code_challenge")).toBe(
      pkceChallenge(pkceVerifierForState(state))
    );
    expect(url.toString()).not.toContain(pkceVerifierForState(state));
    expect(createState).toHaveBeenCalledWith(
      expect.objectContaining({
        discordUserId: 42,
        provider: "gmail",
        expectedConnectedAccountId: 7,
      })
    );
    // Only the hash of the state is stored.
    expect(createState.mock.calls[0][0].stateHash).not.toBe(state);
  });

  it("fails closed when Google config is missing or the redirect is not https", async () => {
    const createState = vi.fn();
    process.env.GOOGLE_CLIENT_SECRET = "";
    await expect(
      createGmailAuthorizationUrl(1, "Work", createState)
    ).rejects.toThrow("not configured");
    process.env.GOOGLE_CLIENT_SECRET = "secret";
    process.env.GOOGLE_REDIRECT_URI = "http://maildm.example.com/cb";
    await expect(
      createGmailAuthorizationUrl(1, "Work", createState)
    ).rejects.toThrow("not configured");
    process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/cb";
    await expect(
      createGmailAuthorizationUrl(
        1,
        "Work",
        vi.fn().mockResolvedValue(undefined)
      )
    ).resolves.toContain("accounts.google.com");
    expect(createState).not.toHaveBeenCalled();
  });
});

describe("token refresh / profile / revoke", () => {
  const encrypted = () => encryptCredential("refresh-token-value");

  it("refresh returns the access token and sends the decrypted grant", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json({ access_token: "access-1", scope: GMAIL_READONLY_SCOPE })
      );
    globalThis.fetch = fetchMock as typeof fetch;
    await expect(refreshGoogleAccessToken(encrypted())).resolves.toBe(
      "access-1"
    );
    const body = String(fetchMock.mock.calls[0][1].body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh-token-value");
  });

  it("invalid_grant on refresh is reauth; broader scope and missing token are classified", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(json({ error: "invalid_grant" }, 400)) as typeof fetch;
    await expect(refreshGoogleAccessToken(encrypted())).rejects.toMatchObject({
      kind: "reauth",
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      json({
        access_token: "a",
        scope: "https://www.googleapis.com/auth/gmail.modify",
      })
    ) as typeof fetch;
    await expect(refreshGoogleAccessToken(encrypted())).rejects.toMatchObject({
      safeCode: "google_scope_not_readonly",
    });

    globalThis.fetch = vi.fn().mockResolvedValue(json({})) as typeof fetch;
    await expect(refreshGoogleAccessToken(encrypted())).rejects.toMatchObject({
      safeCode: "google_refresh_no_token",
    });

    await expect(
      refreshGoogleAccessToken("not-a-ciphertext")
    ).rejects.toMatchObject({
      safeCode: "gmail_credential_undecryptable",
    });
  });

  it("profile email is lowercased; missing email is permanent", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        json({ emailAddress: " User@Example.COM " })
      ) as typeof fetch;
    await expect(getGmailProfileEmail("access")).resolves.toBe(
      "user@example.com"
    );

    globalThis.fetch = vi.fn().mockResolvedValue(json({})) as typeof fetch;
    await expect(getGmailProfileEmail("access")).rejects.toMatchObject({
      safeCode: "gmail_profile_no_email",
    });
  });

  it("revoke treats 200 and already-invalid 400 as revoked, failures as false", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 200 })) as typeof fetch;
    await expect(revokeGoogleToken("tok")).resolves.toBe(true);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 400 })) as typeof fetch;
    await expect(revokeGoogleToken("tok")).resolves.toBe(true);
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("down")) as typeof fetch;
    await expect(revokeGoogleToken("tok")).resolves.toBe(false);
    await expect(revokeGoogleToken("")).resolves.toBe(false);
    await expect(revokeGoogleRefreshToken("garbage")).resolves.toBe(false);
  });
});

describe("OAuth callback route", () => {
  type Handler = (req: unknown, res: FakeRes) => Promise<unknown>;
  class FakeRes {
    headers: Record<string, string> = {};
    redirectedTo: string | undefined;
    statusCode = 0;
    body = "";
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    }
    redirect(path: string) {
      this.redirectedTo = path;
      return this;
    }
    status(code: number) {
      this.statusCode = code;
      return this;
    }
    type() {
      return this;
    }
    send(body: string) {
      this.body = body;
      return this;
    }
  }
  function handlers(): Record<string, Handler> {
    const captured: Record<string, Handler> = {};
    registerGmailOAuthRoutes({
      get: (path: string, fn: Handler) => {
        captured[path] = fn;
      },
      post: (path: string, _mw: unknown, fn: Handler) => {
        captured[path] = fn;
      },
    } as never);
    if (!captured["/api/auth/google/callback"])
      throw new Error("callback route not registered");
    return captured;
  }
  const handler = (): Handler => handlers()["/api/auth/google/callback"];
  const stateRow = (over: Record<string, unknown> = {}) => ({
    id: 1,
    discordUserId: 42,
    provider: "gmail",
    requestedLabel: "Work",
    redirectUri: "https://maildm.example.com/api/auth/google/callback",
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    ...over,
  });

  it("missing state, consent denial, and unknown state all land on /oauth/error", async () => {
    const res1 = new FakeRes();
    await handler()({ query: {} }, res1);
    expect(res1.redirectedTo).toBe("/oauth/error");
    expect(res1.headers["Cache-Control"]).toBe("no-store");

    mocks.getOAuthState.mockResolvedValue(stateRow());
    const res2 = new FakeRes();
    await handler()({ query: { state: "s", error: "access_denied" } }, res2);
    expect(res2.redirectedTo).toBe("/oauth/error");
    expect(mocks.consumeOAuthState).toHaveBeenCalled(); // state burned

    mocks.getOAuthState.mockResolvedValue(null);
    const res3 = new FakeRes();
    await handler()({ query: { state: "s", code: "c" } }, res3);
    expect(res3.redirectedTo).toBe("/oauth/error");
    expect(mocks.upsertGmailAccount).not.toHaveBeenCalled();
  });

  it("happy path: callback stashes pending + confirms; only the POST stores encrypted", async () => {
    const row = stateRow();
    mocks.stateRows = [row];
    mocks.getOAuthState.mockResolvedValue(row);
    mocks.upsertGmailAccount.mockResolvedValue({ id: 1 });
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          access_token: "access-1",
          refresh_token: "refresh-1",
          scope: GMAIL_READONLY_SCOPE,
        })
      )
      .mockResolvedValueOnce(
        json({ emailAddress: "user@example.com" })
      ) as typeof fetch;
    const routes = handlers();
    const res = new FakeRes();
    await routes["/api/auth/google/callback"](
      { query: { state: "state-value", code: "auth-code" } },
      res
    );
    expect(res.body).toContain("Confirm Gmail link");
    expect(res.body).toContain("user@example.com");
    expect(mocks.upsertGmailAccount).not.toHaveBeenCalled();
    const token = /name="confirm_token" value="([^"]+)"/.exec(res.body)?.[1];
    const confirmRes = new FakeRes();
    await routes["/api/auth/google/confirm"](
      { body: { confirm_token: token, action: "confirm" } },
      confirmRes
    );
    expect(confirmRes.body).toContain("Gmail linked");
    const stored = mocks.upsertGmailAccount.mock.calls[0][0];
    expect(stored.accountEmail).toBe("user@example.com");
    expect(stored.encryptedRefreshToken).not.toContain("refresh-1");
    expect(stored.encryptedRefreshToken.startsWith("v2.")).toBe(true);
    expect(stored.grantedScopes).toBe(GMAIL_READONLY_SCOPE);
  });

  it("broader-than-readonly grant is revoked and nothing is stored", async () => {
    mocks.getOAuthState.mockResolvedValue(stateRow());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          access_token: "access-1",
          refresh_token: "refresh-1",
          scope: "https://www.googleapis.com/auth/gmail.modify",
        })
      )
      .mockResolvedValueOnce(new Response("", { status: 200 })); // revoke
    globalThis.fetch = fetchMock as typeof fetch;
    const res = new FakeRes();
    await handler()(
      { query: { state: "state-value", code: "auth-code" } },
      res
    );
    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocks.upsertGmailAccount).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[1][0])).toContain("revoke");
  });

  it("exchange failure redirects to error and stores nothing", async () => {
    mocks.getOAuthState.mockResolvedValue(stateRow());
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(json({ error: "invalid_grant" }, 400)) as typeof fetch;
    const res = new FakeRes();
    await handler()({ query: { state: "state-value", code: "bad-code" } }, res);
    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocks.upsertGmailAccount).not.toHaveBeenCalled();
  });
});
