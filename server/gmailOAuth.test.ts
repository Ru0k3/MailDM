import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./maildmDb", () => ({
  consumeOAuthState: vi.fn(),
  getGmailAccount: vi.fn(),
  upsertGmailAccount: vi.fn(),
  getOAuthState: vi.fn(),
  getGmailAccountByEmail: vi.fn(),
  disconnectAccount: vi.fn(),
}));

// In-memory stand-in for the direct drizzle queries in gmailOAuth
// (pending-grant stash/claim/lookup, account cap, Discord snowflake).
// `where` conditions are not evaluated; each table returns its seeded
// rows and updates are applied to the seeded oauth state row.
const dbState = vi.hoisted(() => ({
  stateRows: [] as Array<Record<string, unknown>>,
  accounts: [] as Array<{ accountEmail: string }>,
  updates: [] as Array<Record<string, unknown>>,
  affectedRows: 1,
}));
vi.mock("./db", async () => {
  const { connectedAccounts, discordUsers, oauthStates } = await import(
    "../drizzle/schema"
  );
  const rowsFor = (table: unknown) =>
    table === oauthStates
      ? dbState.stateRows
      : table === connectedAccounts
        ? dbState.accounts
        : [{ discordUserId: "123456789012345678" }];
  void discordUsers;
  return {
    getDb: async () => ({
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const rows = rowsFor(table);
            return Object.assign(Promise.resolve(rows), {
              limit: async (n: number) => rows.slice(0, n),
            });
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            dbState.updates.push(values);
            if (table === oauthStates && dbState.stateRows[0])
              Object.assign(dbState.stateRows[0], values);
            return [{ affectedRows: dbState.affectedRows }];
          },
        }),
      }),
    }),
  };
});

import {
  classifyGoogleHttpError,
  createGmailAuthorizationUrl,
  decryptGmailRefreshToken,
  isExactlyReadonlyScope,
  pkceVerifierForState,
  refreshGoogleAccessToken,
  registerGmailOAuthRoutes,
  revokeExpiredPendingGrants,
  revokeGoogleRefreshToken,
  revokeGoogleToken,
} from "./gmailOAuth";
import {
  consumeOAuthState,
  disconnectAccount,
  getGmailAccountByEmail,
  getOAuthState,
  upsertGmailAccount,
} from "./maildmDb";
import { decryptCredential, encryptCredential, sha256 } from "./maildmCrypto";
import { GMAIL_READONLY_SCOPE } from "./maildmConfig";
import { MaildmError } from "./maildmTypes";

const originalFetch = globalThis.fetch;
const mocked = {
  consume: vi.mocked(consumeOAuthState),
  peek: vi.mocked(getOAuthState),
  upsert: vi.mocked(upsertGmailAccount),
  byEmail: vi.mocked(getGmailAccountByEmail),
  disconnect: vi.mocked(disconnectAccount),
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = "client-id";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_REDIRECT_URI =
    "https://maildm.example.com/api/auth/google/callback";
  process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString(
    "base64"
  );
  mocked.byEmail.mockResolvedValue(null);
  mocked.upsert.mockResolvedValue(null);
  dbState.stateRows = [];
  dbState.accounts = [];
  dbState.updates = [];
  dbState.affectedRows = 1;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stateRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    discordUserId: 42,
    provider: "gmail",
    requestedLabel: "Work",
    redirectUri: "https://maildm.example.com/api/auth/google/callback",
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    ...overrides,
  };
}

class FakeRes {
  headers: Record<string, string> = {};
  statusCode = 0;
  body = "";
  redirectedTo: string | undefined;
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

function captureRoutes() {
  const handlers: Record<
    string,
    (req: unknown, res: FakeRes) => Promise<unknown>
  > = {};
  const app = {
    get: (path: string, fn: (typeof handlers)[string]) => {
      handlers[path] = fn;
    },
    post: (path: string, _mw: unknown, fn: (typeof handlers)[string]) => {
      handlers[path] = fn;
    },
  };
  registerGmailOAuthRoutes(app as never);
  return {
    async callback(query: Record<string, string>) {
      const res = new FakeRes();
      await handlers["/api/auth/google/callback"]({ query }, res);
      return res;
    },
    async confirm(body: Record<string, string>) {
      const res = new FakeRes();
      await handlers["/api/auth/google/confirm"]({ body }, res);
      return res;
    },
  };
}

function confirmTokenFrom(html: string): string {
  const match = /name="confirm_token" value="([^"]+)"/.exec(html);
  if (!match) throw new Error("confirm token not rendered");
  return match[1];
}

function googleFetch(email = "Person@Example.com", refreshToken = "rt") {
  return vi
    .fn()
    .mockResolvedValueOnce(
      jsonResponse({
        access_token: "at",
        refresh_token: refreshToken,
        scope: GMAIL_READONLY_SCOPE,
      })
    )
    .mockResolvedValueOnce(jsonResponse({ emailAddress: email }));
}

describe("Gmail OAuth hardening", () => {
  it("authorization URL: PKCE S256, select_account, login_hint, no include_granted_scopes", async () => {
    const createState = vi.fn().mockResolvedValue(undefined);
    const url = new URL(
      await createGmailAuthorizationUrl(42, "Work", createState, {
        expectedAccountEmail: "Person@Example.com",
        expectedConnectedAccountId: 9,
      })
    );
    expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
    expect(url.searchParams.get("prompt")).toBe("consent select_account");
    expect(url.searchParams.get("login_hint")).toBe("person@example.com");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const state = url.searchParams.get("state")!;
    const expectedChallenge = createHash("sha256")
      .update(pkceVerifierForState(state))
      .digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(expectedChallenge);
    expect(createState).toHaveBeenCalledWith(
      expect.objectContaining({
        stateHash: sha256(state),
        expectedAccountEmail: "person@example.com",
        expectedConnectedAccountId: 9,
      })
    );
  });

  it("scope must be exactly gmail.readonly", () => {
    expect(isExactlyReadonlyScope(GMAIL_READONLY_SCOPE)).toBe(true);
    expect(
      isExactlyReadonlyScope(
        `${GMAIL_READONLY_SCOPE} https://www.googleapis.com/auth/gmail.modify`
      )
    ).toBe(false);
    expect(
      isExactlyReadonlyScope("https://www.googleapis.com/auth/gmail.modify")
    ).toBe(false);
    expect(isExactlyReadonlyScope(undefined)).toBe(false);
    expect(isExactlyReadonlyScope("")).toBe(false);
  });

  it("error classification: only invalid_grant is reauth", () => {
    expect(
      classifyGoogleHttpError(400, { error: "invalid_grant" }, "google_refresh")
        .kind
    ).toBe("reauth");
    expect(classifyGoogleHttpError(429, null, "gmail").kind).toBe("quota");
    expect(
      classifyGoogleHttpError(
        403,
        { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
        "gmail"
      ).kind
    ).toBe("quota");
    expect(classifyGoogleHttpError(503, null, "gmail").kind).toBe("transient");
    expect(
      classifyGoogleHttpError(
        400,
        { error: "invalid_client" },
        "google_refresh"
      ).kind
    ).toBe("permanent");
  });

  it("callback GET stores nothing: stashes a pending grant and renders a confirmation page naming Discord id + Gmail", async () => {
    const row = stateRow();
    dbState.stateRows = [row];
    mocked.peek.mockResolvedValue(row as never);
    const fetchMock = googleFetch();
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.callback({
      code: "auth-code",
      state: "raw-state",
    });

    // No account stored on the GET, no state consumed: only a pending stash.
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body).toContain("123456789012345678"); // Discord user id
    expect(res.body).toContain("person@example.com"); // Gmail address
    expect(res.body).toContain(
      'method="post" action="/api/auth/google/confirm"'
    );
    expect(res.body).toContain("Do not share");
    const tokenBody = new URLSearchParams(
      String(fetchMock.mock.calls[0]?.[1]?.body)
    );
    expect(tokenBody.get("code_verifier")).toBe(
      pkceVerifierForState("raw-state")
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "gmail.googleapis.com/gmail/v1/users/me/profile"
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain("userinfo");
    // Pending grant is AAD-bound to the owner; only the token hash is stored.
    const stash = dbState.updates[0];
    expect(stash.pendingAccountEmail).toBe("person@example.com");
    expect(stash.confirmTokenHash).toBe(sha256(confirmTokenFrom(res.body)));
    expect(
      decryptCredential(String(stash.pendingEncryptedRefreshToken), {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      })
    ).toBe("rt");
    expect(() =>
      decryptCredential(String(stash.pendingEncryptedRefreshToken), {
        purpose: "gmail-refresh-token",
        ownerId: 99,
      })
    ).toThrow();

    // The confirmation POST is what links the account.
    const confirmRes = await routes.confirm({
      confirm_token: confirmTokenFrom(res.body),
      action: "confirm",
    });
    expect(confirmRes.body).toContain("Gmail linked");
    expect(mocked.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        discordUserId: 42,
        accountEmail: "person@example.com",
        encryptedAccessToken: null,
        tokenExpiresAt: null,
        grantedScopes: GMAIL_READONLY_SCOPE,
      })
    );
    const stored = mocked.upsert.mock.calls[0][0] as {
      encryptedRefreshToken: string;
    };
    expect(
      decryptCredential(stored.encryptedRefreshToken, {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      })
    ).toBe("rt");
  });

  it("confirm with a wrong token links nothing", async () => {
    const row = stateRow({
      pendingEncryptedRefreshToken: encryptCredential("rt", {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      }),
      pendingAccountEmail: "person@example.com",
      confirmTokenHash: sha256("the-real-token-value-0123456789abcd"),
      confirmExpiresAt: new Date(Date.now() + 60_000),
    });
    dbState.stateRows = []; // hash lookup finds no row for the wrong token
    const routes = captureRoutes();
    const res = await routes.confirm({
      confirm_token: "a-wrong-token-value-0123456789abcde",
      action: "confirm",
    });
    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocked.upsert).not.toHaveBeenCalled();
    void row;
  });

  it("deny revokes the pending grant and links nothing", async () => {
    const row = stateRow();
    dbState.stateRows = [row];
    mocked.peek.mockResolvedValue(row as never);
    const fetchMock = googleFetch().mockResolvedValueOnce(
      jsonResponse({}, 200)
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const page = await routes.callback({ code: "c", state: "raw-state" });
    const res = await routes.confirm({
      confirm_token: confirmTokenFrom(page.body),
      action: "deny",
    });
    expect(res.body).toContain("Nothing was linked");
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("revoke");
    const revokeBody = new URLSearchParams(
      String(fetchMock.mock.calls[2]?.[1]?.body)
    );
    expect(revokeBody.get("token")).toBe("rt");
  });

  it("expired confirmation revokes the pending grant and links nothing", async () => {
    const row = stateRow({
      pendingEncryptedRefreshToken: encryptCredential("rt", {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      }),
      pendingAccountEmail: "person@example.com",
      confirmTokenHash: sha256("expired-token-value-0123456789abcd"),
      confirmExpiresAt: new Date(Date.now() - 1_000),
    });
    dbState.stateRows = [row];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 200));
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.confirm({
      confirm_token: "expired-token-value-0123456789abcd",
      action: "confirm",
    });
    expect(res.statusCode).toBe(410);
    expect(res.body).toContain("expired");
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("revoke");
  });

  it("revokeExpiredPendingGrants revokes stale pending grants", async () => {
    dbState.stateRows = [
      stateRow({
        pendingEncryptedRefreshToken: encryptCredential("stale-rt", {
          purpose: "gmail-refresh-token",
          ownerId: 42,
        }),
        pendingAccountEmail: "person@example.com",
        confirmTokenHash: sha256("stale-token"),
        confirmExpiresAt: new Date(Date.now() - 60_000),
      }),
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 200));
    globalThis.fetch = fetchMock as typeof fetch;
    await expect(revokeExpiredPendingGrants()).resolves.toBe(1);
    const revokeBody = new URLSearchParams(
      String(fetchMock.mock.calls[0]?.[1]?.body)
    );
    expect(revokeBody.get("token")).toBe("stale-rt");
  });

  it("callback: account cap revokes the grant, stores nothing, explains clearly", async () => {
    const row = stateRow();
    dbState.stateRows = [row];
    dbState.accounts = [1, 2, 3, 4, 5].map(n => ({
      accountEmail: `user${n}@example.com`,
    }));
    mocked.peek.mockResolvedValue(row as never);
    mocked.consume.mockResolvedValue(row as never);
    const fetchMock = googleFetch("sixth@example.com").mockResolvedValueOnce(
      jsonResponse({}, 200)
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.callback({ code: "c", state: "raw-state" });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("limit");
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(dbState.updates).toHaveLength(0); // nothing stashed
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("revoke");
  });

  it("confirm: a race past the account cap is undone after storing", async () => {
    const row = stateRow({
      pendingEncryptedRefreshToken: encryptCredential("rt", {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      }),
      pendingAccountEmail: "sixth@example.com",
      confirmTokenHash: sha256("race-token-value-0123456789abcdef"),
      confirmExpiresAt: new Date(Date.now() + 60_000),
    });
    dbState.stateRows = [row];
    dbState.accounts = [1, 2, 3, 4].map(n => ({
      accountEmail: `user${n}@example.com`,
    }));
    // A parallel confirmation lands two accounts while this one stores.
    mocked.upsert.mockImplementation(async () => {
      dbState.accounts.push(
        { accountEmail: "fifth@example.com" },
        { accountEmail: "sixth@example.com" }
      );
      return { id: 99 } as never;
    });
    mocked.disconnect.mockResolvedValue(true);
    const fetchMock = vi.fn(async () => jsonResponse({}, 200));
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.confirm({
      confirm_token: "race-token-value-0123456789abcdef",
      action: "confirm",
    });
    expect(res.statusCode).toBe(403);
    expect(mocked.disconnect).toHaveBeenCalledWith(42, 99);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("revoke");
  });

  it("callback: broader granted scope is revoked and never stored", async () => {
    mocked.peek.mockResolvedValue(stateRow() as never);
    mocked.consume.mockResolvedValue(stateRow() as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "at",
          refresh_token: "rt",
          scope: `${GMAIL_READONLY_SCOPE} https://www.googleapis.com/auth/gmail.send`,
        })
      )
      .mockResolvedValueOnce(jsonResponse({}, 200));
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.callback({
      code: "auth-code",
      state: "raw-state",
    });

    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "oauth2.googleapis.com/revoke"
    );
    expect(mocked.consume).toHaveBeenCalled(); // state burned on scope violation
  });

  it("callback: transient exchange failure does not burn the state", async () => {
    mocked.peek.mockResolvedValue(stateRow() as never);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: "backend_error" }, 503)
      ) as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.callback({
      code: "auth-code",
      state: "raw-state",
    });

    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.upsert).not.toHaveBeenCalled();
  });

  it("callback: reauthorize with a different mailbox is rejected and revoked", async () => {
    mocked.peek.mockResolvedValue(
      stateRow({ expectedAccountEmail: "work@example.com" }) as never
    );
    mocked.consume.mockResolvedValue(stateRow() as never);
    const fetchMock = googleFetch("personal@example.com").mockResolvedValueOnce(
      jsonResponse({}, 200)
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const res = await routes.callback({
      code: "auth-code",
      state: "raw-state",
    });

    expect(res.redirectedTo).toBe("/oauth/error");
    expect(mocked.upsert).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("revoke");
  });

  it("confirm: re-linking revokes the previous refresh token after storing the new one", async () => {
    const row = stateRow();
    dbState.stateRows = [row];
    mocked.peek.mockResolvedValue(row as never);
    mocked.byEmail.mockResolvedValue({
      id: 9,
      discordUserId: 42,
      encryptedRefreshToken: encryptCredential("old-refresh-token", {
        purpose: "gmail-refresh-token",
        ownerId: 42,
      }),
    } as never);
    const fetchMock = googleFetch(
      "person@example.com",
      "new-refresh-token"
    ).mockResolvedValueOnce(jsonResponse({}, 200));
    globalThis.fetch = fetchMock as typeof fetch;

    const routes = captureRoutes();
    const page = await routes.callback({ code: "c", state: "raw-state" });
    expect(mocked.upsert).not.toHaveBeenCalled();
    const res = await routes.confirm({
      confirm_token: confirmTokenFrom(page.body),
      action: "confirm",
    });
    expect(res.body).toContain("Gmail linked");
    expect(mocked.upsert).toHaveBeenCalled();
    const revokeBody = new URLSearchParams(
      String(fetchMock.mock.calls[2]?.[1]?.body)
    );
    expect(revokeBody.get("token")).toBe("old-refresh-token");
  });

  it("AAD decrypt: bound owner passes, legacy unbound falls back, another owner's ciphertext is rejected", async () => {
    const bound = encryptCredential("rt-bound", {
      purpose: "gmail-refresh-token",
      ownerId: 42,
    });
    expect(decryptGmailRefreshToken(bound, 42)).toEqual({
      raw: "rt-bound",
      legacy: false,
    });
    expect(() => decryptGmailRefreshToken(bound, 99)).toThrow(
      /does not belong/
    );
    const legacy = encryptCredential("rt-legacy"); // v2 unbound
    expect(decryptGmailRefreshToken(legacy, 42)).toEqual({
      raw: "rt-legacy",
      legacy: true,
    });
    // Refresh + revoke honour the owner context and the legacy fallback.
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ access_token: "fresh", scope: GMAIL_READONLY_SCOPE })
    ) as typeof fetch;
    await expect(refreshGoogleAccessToken(bound, 42)).resolves.toBe("fresh");
    await expect(refreshGoogleAccessToken(legacy, 42)).resolves.toBe("fresh");
    await expect(refreshGoogleAccessToken(bound, 99)).rejects.toMatchObject({
      safeCode: "gmail_credential_undecryptable",
    });
    const revokeFetch = vi.fn(async () => jsonResponse({}, 200));
    globalThis.fetch = revokeFetch as typeof fetch;
    await expect(revokeGoogleRefreshToken(legacy, 42)).resolves.toBe(true);
    await expect(revokeGoogleRefreshToken(bound, 99)).resolves.toBe(false);
  });

  it("refresh: invalid_grant is reauth, transient 5xx retries then succeeds", async () => {
    const encrypted = encryptCredential("refresh-token");
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: "invalid_grant" }, 400)
      ) as typeof fetch;
    const failure = await refreshGoogleAccessToken(encrypted).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(MaildmError);
    expect((failure as MaildmError).kind).toBe("reauth");

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "backend_error" }, 503))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "fresh", scope: GMAIL_READONLY_SCOPE })
      ) as typeof fetch;
    await expect(refreshGoogleAccessToken(encrypted)).resolves.toBe("fresh");
  });

  it("revokeGoogleToken treats already-invalid as revoked", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: "invalid_token" }, 400)
      ) as typeof fetch;
    await expect(revokeGoogleToken("gone")).resolves.toBe(true);
  });
});
