import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { createPool, type PoolOptions } from "mysql2/promise";
import { ENV } from "./env";

/**
 * Database connection.
 *
 * DATABASE_URL is a mysql:// URL. Pool/TLS behaviour is configured through
 * its query parameters (all optional):
 *
 *   mysql://user:pass@host:3306/maildm?connectionLimit=10&ssl=true
 *
 * - connectionLimit / poolSize: max pooled connections (default 10, 1..100).
 * - queueLimit: max queued waiters when the pool is exhausted (default 100,
 *   clamped 1..10000 — always finite; mysql2's 0 = unbounded queue would let
 *   a stuck database pile up unbounded pending requests in memory).
 * - connectTimeout: milliseconds to establish a connection (default 10000).
 * - queryTimeout: per-query inactivity timeout in milliseconds (default
 *   30000, clamped 1000..120000). mysql2 has no pool-level query timeout —
 *   only the per-query `timeout` option — so applyQueryTimeout injects it
 *   into every pool/connection query and execute call (drizzle included).
 *   On timeout mysql2 destroys that connection, so a hung query cannot
 *   hold a pooled connection forever.
 * - ssl / ssl-mode: TLS to the MySQL server. `ssl=true`, `ssl-mode=REQUIRED`,
 *   or a JSON object such as ssl={"rejectUnauthorized":true} enables TLS with
 *   certificate verification; `ssl=false` / `ssl-mode=DISABLED` disables it.
 *   A remote (non-localhost) host without TLS logs a warning at startup —
 *   queries carry PII and encrypted-credential rows, so production
 *   deployments should always set ssl=true unless the database is reached
 *   over a private network that already encrypts traffic.
 *
 * Unknown query parameters are ignored (never forwarded to the driver).
 * Raw driver errors are never logged: they can embed the connection URL,
 * host, or query parameters. Only the error code is logged.
 */

export type ParsedDatabaseUrl = {
  host: string;
  isLocalHost: boolean;
  tlsEnabled: boolean;
  poolOptions: PoolOptions;
  /** Per-query timeout injected by applyQueryTimeout (not a PoolOption). */
  queryTimeoutMs: number;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function boundedInt(
  value: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseTls(
  params: URLSearchParams
): false | { rejectUnauthorized: boolean } {
  const sslMode = params.get("ssl-mode")?.toUpperCase();
  if (sslMode === "DISABLED") return false;
  if (
    sslMode === "REQUIRED" ||
    sslMode === "VERIFY_CA" ||
    sslMode === "VERIFY_IDENTITY"
  ) {
    return { rejectUnauthorized: true };
  }
  const ssl = params.get("ssl");
  if (ssl === null) return false;
  const lowered = ssl.toLowerCase();
  if (lowered === "false" || lowered === "0" || lowered === "disabled")
    return false;
  if (lowered === "true" || lowered === "1" || lowered === "required") {
    return { rejectUnauthorized: true };
  }
  try {
    const parsed = JSON.parse(ssl) as { rejectUnauthorized?: unknown };
    return { rejectUnauthorized: parsed.rejectUnauthorized !== false };
  } catch {
    // Unparseable ssl param: fail safe by enabling verified TLS.
    return { rejectUnauthorized: true };
  }
}

/** Pure DATABASE_URL parsing (unit-tested); never includes credentials in output. */
export function parseDatabaseUrl(databaseUrl: string): ParsedDatabaseUrl {
  const url = new URL(databaseUrl);
  const params = url.searchParams;
  const tls = parseTls(params);
  const poolOptions: PoolOptions = {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, "") || undefined,
    connectionLimit: boundedInt(
      params.get("connectionLimit") ?? params.get("poolSize"),
      10,
      1,
      100
    ),
    queueLimit: boundedInt(params.get("queueLimit"), 100, 1, 10000),
    connectTimeout: boundedInt(
      params.get("connectTimeout"),
      10000,
      1000,
      60000
    ),
    waitForConnections: true,
    enableKeepAlive: true,
    charset: "utf8mb4",
    ...(tls ? { ssl: tls } : {}),
  };
  return {
    host: url.hostname,
    isLocalHost: LOCAL_HOSTS.has(url.hostname.toLowerCase()),
    tlsEnabled: tls !== false,
    poolOptions,
    queryTimeoutMs: boundedInt(params.get("queryTimeout"), 30000, 1000, 120000),
  };
}

type QueryFn = (sqlOrOptions: unknown, ...rest: unknown[]) => unknown;
type QueryableLike = {
  query?: QueryFn;
  execute?: QueryFn;
  getConnection?: (...args: unknown[]) => Promise<QueryableLike>;
};

const timeoutWrapped = new WeakSet<object>();

function withQueryTimeout(sqlOrOptions: unknown, timeoutMs: number): unknown {
  if (typeof sqlOrOptions === "string")
    return { sql: sqlOrOptions, timeout: timeoutMs };
  if (sqlOrOptions && typeof sqlOrOptions === "object") {
    const options = sqlOrOptions as { timeout?: unknown };
    // An explicit per-query timeout from the caller wins over the default.
    return options.timeout === undefined
      ? { ...options, timeout: timeoutMs }
      : sqlOrOptions;
  }
  return sqlOrOptions;
}

function wrapQueryable(target: QueryableLike, timeoutMs: number): void {
  if (timeoutWrapped.has(target)) return;
  timeoutWrapped.add(target);
  for (const method of ["query", "execute"] as const) {
    const original = target[method];
    if (typeof original !== "function") continue;
    const bound = original.bind(target);
    target[method] = (sqlOrOptions: unknown, ...rest: unknown[]) =>
      bound(withQueryTimeout(sqlOrOptions, timeoutMs), ...rest);
  }
}

/**
 * Inject mysql2's per-query `timeout` into every query/execute on the pool
 * and on connections handed out by getConnection (drizzle transactions run
 * on a pooled connection, not the pool). Mutates in place so drizzle's
 * pool detection (`"getConnection" in client`) and identity are preserved.
 * Exported for tests; getDb applies it to the real pool.
 */
export function applyQueryTimeout(
  pool: QueryableLike,
  timeoutMs: number
): void {
  wrapQueryable(pool, timeoutMs);
  const originalGetConnection = pool.getConnection;
  if (typeof originalGetConnection === "function") {
    const bound = originalGetConnection.bind(pool);
    pool.getConnection = async (...args: unknown[]) => {
      const connection = await bound(...args);
      if (connection && typeof connection === "object")
        wrapQueryable(connection, timeoutMs);
      return connection;
    };
  }
}

/** Error code only — messages can embed the URL/host/query parameters. */
export function safeDbErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) return code;
  }
  return "db_error";
}

let _db: MySql2Database | null = null;
let _pool: ReturnType<typeof createPool> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
// Boot-time config validation (validateEnv) is what guarantees DATABASE_URL
// is present and well-formed in a real deployment.
export async function getDb() {
  if (!_db && ENV.databaseUrl) {
    try {
      const parsed = parseDatabaseUrl(ENV.databaseUrl);
      if (!parsed.isLocalHost && !parsed.tlsEnabled) {
        console.warn(
          "[Database] Remote MySQL host without TLS; set ?ssl=true in DATABASE_URL unless the database is on a private encrypted network."
        );
      }
      _pool = createPool(parsed.poolOptions);
      applyQueryTimeout(
        _pool as unknown as QueryableLike,
        parsed.queryTimeoutMs
      );
      _db = drizzle(_pool);
    } catch (error) {
      console.warn(`[Database] Failed to connect: ${safeDbErrorCode(error)}`);
      _db = null;
      _pool = null;
    }
  }
  return _db;
}

/** Close the connection pool on graceful shutdown. */
export async function closeDb(): Promise<void> {
  const pool = _pool;
  _db = null;
  _pool = null;
  await pool?.end().catch(() => undefined);
}
