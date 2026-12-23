import crypto from "node:crypto";
import fs from "node:fs";
import { ensureRuntimeDirs, OAUTH_FILE } from "./paths.js";
function readPositiveEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

const ACCESS_TOKEN_TTL_MS = Math.floor(readPositiveEnv("MCPX_OAUTH_ACCESS_TTL_HOURS", 30 * 24) * 3600 * 1000);
const REFRESH_TOKEN_TTL_MS = Math.floor(readPositiveEnv("MCPX_OAUTH_REFRESH_TTL_DAYS", 90) * 24 * 3600 * 1000);
const REFRESH_GRACE_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_AUTH_TTL_MS = 10 * 60 * 1000;
const MAX_CLIENTS = 100;
const MAX_TOKENS_PER_CLIENT_SLUG = 5;

export type TokenAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClient {
  clientId: string;
  clientSecretHash: string | null;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenAuthMethod;
  createdAt: number;
}

export interface OAuthTokenRecord {
  accessTokenHash: string;
  refreshTokenHash: string;
  clientId: string;
  slug: string;
  boundTokenHash: string;
  scope: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

interface OAuthStore {
  clients: Record<string, OAuthClient>;
  tokens: OAuthTokenRecord[];
}

export interface PendingAuthRequest {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  scope: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  lockedSlug: string | null;
  createdAt: number;
  expiresAt: number;
}

export interface PendingAuthCode {
  code: string;
  clientId: string;
  redirectUri: string;
  slug: string;
  boundTokenHash: string;
  scope: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  expiresAt: number;
}

const pendingRequests = new Map<string, PendingAuthRequest>();
const pendingCodes = new Map<string, PendingAuthCode>();

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function pruneMemory(): void {
  const now = Date.now();
  for (const [id, req] of pendingRequests) {
    if (req.expiresAt <= now) pendingRequests.delete(id);
  }
  for (const [code, rec] of pendingCodes) {
    if (rec.expiresAt <= now) pendingCodes.delete(code);
  }
}

function loadStore(): OAuthStore {
  ensureRuntimeDirs();
  if (!fs.existsSync(OAUTH_FILE)) {
    return { clients: {}, tokens: [] };
  }
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = JSON.parse(fs.readFileSync(OAUTH_FILE, "utf8")) as Partial<OAuthStore>;
      return {
        clients: raw.clients && typeof raw.clients === "object" ? raw.clients : {},
        tokens: Array.isArray(raw.tokens) ? raw.tokens : [],
      };
    } catch (err) {
      lastErr = err;
      const code = (err as { code?: string }).code;
      if (code === "ENOENT") return { clients: {}, tokens: [] };
      const waitEnd = Date.now() + 25;
      while (Date.now() < waitEnd) {}
    }
  }
  throw new Error(
    `Failed to read OAuth store (${OAUTH_FILE}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

function saveStore(store: OAuthStore): void {
  ensureRuntimeDirs();
  const now = Date.now();
  const alive = store.tokens.filter((t) => t.refreshExpiresAt > now || t.accessExpiresAt > now);
  const grouped = new Map<string, OAuthTokenRecord[]>();
  for (const t of alive) {
    const key = `${t.clientId}::${t.slug}`;
    const list = grouped.get(key) ?? [];
    list.push(t);
    grouped.set(key, list);
  }
  const kept: OAuthTokenRecord[] = [];
  for (const list of grouped.values()) {
    list.sort((a, b) => b.accessExpiresAt - a.accessExpiresAt);
    kept.push(...list.slice(0, MAX_TOKENS_PER_CLIENT_SLUG));
  }
  store.tokens = kept;

  const clientEntries = Object.entries(store.clients);
  if (clientEntries.length > MAX_CLIENTS) {
    clientEntries.sort((a, b) => a[1].createdAt - b[1].createdAt);
    const keep = clientEntries.slice(clientEntries.length - MAX_CLIENTS);
    store.clients = Object.fromEntries(keep);
  }
  const tmpFile = `${OAUTH_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2) + "\n", "utf8");
  let renamed = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpFile, OAUTH_FILE);
      renamed = true;
      break;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") break;
      const waitEnd = Date.now() + 25;
      while (Date.now() < waitEnd) {}
    }
  }
  if (!renamed) {
    try {
      fs.copyFileSync(tmpFile, OAUTH_FILE);
      fs.unlinkSync(tmpFile);
    } catch {
      try { fs.unlinkSync(tmpFile); } catch {}
      throw new Error(`Failed to persist OAuth store (${OAUTH_FILE}).`);
    }
  }
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(OAUTH_FILE, 0o600);
    } catch {
    }
  }
}

export function getBaseUrl(publicUrl: string | null, host: string, port: number): string {
  if (publicUrl && publicUrl.trim()) {
    return publicUrl.trim().replace(/\/+$/, "");
  }
  return `http://${host}:${port}`;
}

export function isValidRedirectUri(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseResourceSlug(resource: string | null, baseUrl: string): string | null {
  if (!resource) return null;
  try {
    const resUrl = new URL(resource);
    const expected = new URL(baseUrl);
    if (resUrl.origin.toLowerCase() !== expected.origin.toLowerCase()) return null;
    const match = resUrl.pathname.match(/^\/mcp\/([a-z0-9][a-z0-9-]{0,48}[a-z0-9]?)\/?$/i);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

export function registerOAuthClient(params: {
  clientName?: string;
  redirectUris: string[];
  tokenEndpointAuthMethod?: string;
}): { client: OAuthClient; clientSecret: string | null } {
  const methodRaw = params.tokenEndpointAuthMethod ?? "client_secret_basic";
  const tokenEndpointAuthMethod: TokenAuthMethod =
    methodRaw === "none" || methodRaw === "client_secret_post" || methodRaw === "client_secret_basic"
      ? methodRaw
      : "client_secret_basic";

  const clientId = "mcpx_cli_" + crypto.randomBytes(16).toString("hex");
  const clientSecret =
    tokenEndpointAuthMethod === "none" ? null : "mcpx_sec_" + crypto.randomBytes(24).toString("hex");

  const client: OAuthClient = {
    clientId,
    clientSecretHash: clientSecret ? sha256Hex(clientSecret) : null,
    clientName: (params.clientName ?? "MCP Client").trim().slice(0, 80) || "MCP Client",
    redirectUris: Array.from(new Set(params.redirectUris)),
    tokenEndpointAuthMethod,
    createdAt: Date.now(),
  };

  const store = loadStore();
  store.clients[clientId] = client;
  saveStore(store);

  return { client, clientSecret };
}

export function getOAuthClient(clientId: string): OAuthClient | null {
  if (!clientId) return null;
  const store = loadStore();
  return store.clients[clientId] ?? null;
}

export function verifyClientSecret(client: OAuthClient, providedSecret: string | null): boolean {
  if (client.tokenEndpointAuthMethod === "none") return true;
  if (!client.clientSecretHash || !providedSecret) return false;
  return safeEqualHex(sha256Hex(providedSecret), client.clientSecretHash);
}

export function createPendingAuthRequest(
  params: Omit<PendingAuthRequest, "id" | "createdAt" | "expiresAt">
): PendingAuthRequest {
  pruneMemory();
  const id = crypto.randomBytes(24).toString("hex");
  const now = Date.now();
  const req: PendingAuthRequest = {
    ...params,
    id,
    createdAt: now,
    expiresAt: now + PENDING_AUTH_TTL_MS,
  };
  pendingRequests.set(id, req);
  return req;
}

export function getPendingAuthRequest(id: string): PendingAuthRequest | null {
  pruneMemory();
  const req = pendingRequests.get(id);
  if (!req || req.expiresAt <= Date.now()) {
    pendingRequests.delete(id);
    return null;
  }
  return req;
}

export function consumePendingAuthRequest(id: string): PendingAuthRequest | null {
  const req = getPendingAuthRequest(id);
  pendingRequests.delete(id);
  return req;
}

export function createAuthCode(params: Omit<PendingAuthCode, "code" | "expiresAt">): string {
  pruneMemory();
  const code = "mcpxc_" + crypto.randomBytes(24).toString("hex");
  pendingCodes.set(code, {
    ...params,
    code,
    expiresAt: Date.now() + AUTH_CODE_TTL_MS,
  });
  return code;
}

export function consumeAuthCode(code: string): PendingAuthCode | null {
  pruneMemory();
  const rec = pendingCodes.get(code);
  pendingCodes.delete(code);
  if (!rec || rec.expiresAt <= Date.now()) return null;
  return rec;
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!verifier || verifier.length < 43 || verifier.length > 128) return false;
  const computed = crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(challenge, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function issueTokenPair(params: {
  clientId: string;
  slug: string;
  boundTokenHash: string;
  scope: string;
}): { accessToken: string; refreshToken: string; expiresIn: number; scope: string } {
  const now = Date.now();
  const accessToken = "mcpxo_" + crypto.randomBytes(28).toString("hex");
  const refreshToken = "mcpxr_" + crypto.randomBytes(28).toString("hex");

  const store = loadStore();
  store.tokens.push({
    accessTokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    clientId: params.clientId,
    slug: params.slug,
    boundTokenHash: params.boundTokenHash,
    scope: params.scope || "mcp",
    accessExpiresAt: now + ACCESS_TOKEN_TTL_MS,
    refreshExpiresAt: now + REFRESH_TOKEN_TTL_MS,
  });
  saveStore(store);

  return {
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    scope: params.scope || "mcp",
  };
}

export type OAuthVerifyResult =
  | { ok: true }
  | { ok: false; reason: "not_oauth" | "token_not_found" | "wrong_slug" | "oauth_expired" | "project_token_rotated" };

export function verifyOAuthAccessTokenDetailed(
  rawToken: string,
  slug: string,
  expectedTokenHash: string
): OAuthVerifyResult {
  if (!rawToken.startsWith("mcpxo_")) return { ok: false, reason: "not_oauth" };
  const providedHash = sha256Hex(rawToken);
  const now = Date.now();
  const store = loadStore();
  let matched: OAuthTokenRecord | null = null;
  for (const rec of store.tokens) {
    if (safeEqualHex(rec.accessTokenHash, providedHash)) {
      matched = rec;
      break;
    }
  }
  if (!matched) return { ok: false, reason: "token_not_found" };
  if (matched.slug !== slug) return { ok: false, reason: "wrong_slug" };
  if (matched.accessExpiresAt <= now) return { ok: false, reason: "oauth_expired" };
  if (!safeEqualHex(matched.boundTokenHash, expectedTokenHash)) {
    return { ok: false, reason: "project_token_rotated" };
  }
  return { ok: true };
}

export function verifyOAuthAccessToken(
  rawToken: string,
  slug: string,
  expectedTokenHash: string
): boolean {
  return verifyOAuthAccessTokenDetailed(rawToken, slug, expectedTokenHash).ok;
}

export function findRefreshTokenRecord(
  rawRefreshToken: string,
  clientId: string
): OAuthTokenRecord | null {
  if (!rawRefreshToken.startsWith("mcpxr_")) return null;
  const providedHash = sha256Hex(rawRefreshToken);
  const now = Date.now();
  const store = loadStore();
  for (const rec of store.tokens) {
    if (rec.refreshExpiresAt <= now) continue;
    if (rec.clientId !== clientId) continue;
    if (safeEqualHex(rec.refreshTokenHash, providedHash)) return rec;
  }
  return null;
}

export function rotateRefreshTokenRecord(
  oldRecord: OAuthTokenRecord,
  boundTokenHash: string
): { accessToken: string; refreshToken: string; expiresIn: number; scope: string } {
  const now = Date.now();
  const accessToken = "mcpxo_" + crypto.randomBytes(28).toString("hex");
  const refreshToken = "mcpxr_" + crypto.randomBytes(28).toString("hex");

  const store = loadStore();
  const graceUntil = now + REFRESH_GRACE_MS;
  store.tokens = store.tokens.map((t) => {
    if (!safeEqualHex(t.refreshTokenHash, oldRecord.refreshTokenHash)) return t;
    // Keep previous token pair briefly valid so concurrent or slow-to-update MCP clients do not hit immediate 401s.
    return {
      ...t,
      accessExpiresAt: graceUntil,
      refreshExpiresAt: Math.min(t.refreshExpiresAt, graceUntil),
    };
  });
  store.tokens.push({
    accessTokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    clientId: oldRecord.clientId,
    slug: oldRecord.slug,
    boundTokenHash,
    scope: oldRecord.scope,
    accessExpiresAt: now + ACCESS_TOKEN_TTL_MS,
    refreshExpiresAt: now + REFRESH_TOKEN_TTL_MS,
  });
  saveStore(store);

  return {
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    scope: oldRecord.scope,
  };
}

export function revokeOAuthToken(rawToken: string): void {
  if (!rawToken) return;
  const providedHash = sha256Hex(rawToken);
  const store = loadStore();
  const next = store.tokens.filter(
    (t) =>
      !safeEqualHex(t.accessTokenHash, providedHash) &&
      !safeEqualHex(t.refreshTokenHash, providedHash)
  );
  if (next.length !== store.tokens.length) {
    store.tokens = next;
    saveStore(store);
  }
}