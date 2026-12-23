import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import { loadConfig } from "./config.js";
import { isSameOrInside, SECRETS_DIR } from "./paths.js";
import { resolveEffectiveProxy } from "./proxy.js";
import type { GscConfig } from "./registry.js";

export const GSC_READONLY_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
export const GSC_WRITE_SCOPE = "https://www.googleapis.com/auth/webmasters";

const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const GSC_API_BASE = "https://searchconsole.googleapis.com";
const MAX_KEY_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export interface ServiceAccountKey {
  type: string;
  project_id?: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface GscSiteEntry {
  siteUrl: string;
  permissionLevel: string;
}

export interface GscAnalyticsRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

export interface GscAnalyticsResponse {
  rows?: GscAnalyticsRow[];
  responseAggregationType?: string;
}

export interface GscSitemapContent {
  type?: string;
  submitted?: string | number;
  indexed?: string | number;
}

export interface GscSitemap {
  path: string;
  lastSubmitted?: string;
  isPending?: boolean;
  isSitemapsIndex?: boolean;
  type?: string;
  lastDownloaded?: string;
  warnings?: string | number;
  errors?: string | number;
  contents?: GscSitemapContent[];
}

export interface GscInspectionResponse {
  inspectionResult?: {
    inspectionResultLink?: string;
    indexStatusResult?: {
      verdict?: string;
      coverageState?: string;
      robotsTxtState?: string;
      indexingState?: string;
      lastCrawlTime?: string;
      pageFetchState?: string;
      googleCanonical?: string;
      userCanonical?: string;
      crawledAs?: string;
      sitemap?: string[];
      referringUrls?: string[];
    };
    mobileUsabilityResult?: {
      verdict?: string;
      issues?: Array<{ issueType?: string; severity?: string; message?: string }>;
    };
    richResultsResult?: {
      verdict?: string;
      detectedItems?: Array<{
        richResultType?: string;
        items?: Array<{
          name?: string;
          issues?: Array<{ issueMessage?: string; severity?: string }>;
        }>;
      }>;
    };
  };
}

interface HttpResult {
  status: number;
  bodyText: string;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

export function loadAndValidateKeyFile(keyPath: string): ServiceAccountKey {
  if (!fs.existsSync(keyPath)) {
    throw new Error(`Key file not found: ${keyPath}`);
  }
  const stat = fs.statSync(keyPath);
  if (!stat.isFile()) {
    throw new Error(`Key path is not a file: ${keyPath}`);
  }
  if (stat.size > MAX_KEY_BYTES) {
    throw new Error("Key file is unexpectedly large (expected Google Service Account JSON under 64 KB).");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(keyPath, "utf8"));
  } catch {
    throw new Error("Key file is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Key file JSON must be an object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.type !== "service_account") {
    throw new Error(`Invalid key type "${String(obj.type ?? "")}". Expected "service_account".`);
  }
  if (typeof obj.client_email !== "string" || !obj.client_email.includes("@")) {
    throw new Error("Key file is missing a valid client_email.");
  }
  if (typeof obj.private_key !== "string" || !obj.private_key.includes("PRIVATE KEY")) {
    throw new Error("Key file is missing a valid private_key.");
  }
  try {
    const keyObj = crypto.createPrivateKey(obj.private_key);
    if (keyObj.asymmetricKeyType !== "rsa") {
      throw new Error("Service account private_key must be RSA.");
    }
  } catch (err) {
    throw new Error(`Invalid private_key: ${err instanceof Error ? err.message : String(err)}`);
  }

  const tokenUri = typeof obj.token_uri === "string" && obj.token_uri.trim()
    ? obj.token_uri.trim()
    : DEFAULT_TOKEN_URI;
  const parsedTokenUri = new URL(tokenUri);
  if (parsedTokenUri.protocol !== "https:") {
    throw new Error("Service account token_uri must use https://.");
  }

  return {
    type: "service_account",
    project_id: typeof obj.project_id === "string" ? obj.project_id : undefined,
    client_email: obj.client_email.trim(),
    private_key: obj.private_key,
    token_uri: tokenUri,
  };
}

export function assertUrlMatchesSite(rawUrl: string, siteUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed.");
  }
  if (siteUrl.startsWith("sc-domain:")) {
    const domain = siteUrl.slice("sc-domain:".length).toLowerCase().replace(/\.+$/, "");
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (host !== domain && !host.endsWith("." + domain)) {
      throw new Error(`URL host "${host}" does not match configured property "${siteUrl}".`);
    }
    return parsed.toString();
  }
  const prefix = new URL(siteUrl);
  if (
    parsed.origin.toLowerCase() !== prefix.origin.toLowerCase() ||
    !parsed.pathname.startsWith(prefix.pathname)
  ) {
    throw new Error(`URL "${parsed.toString()}" is outside configured property "${siteUrl}".`);
  }
  return parsed.toString();
}

interface RawRequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

function parseChunkedBody(buf: Buffer): { done: boolean; body: Buffer; error?: string } {
  const parts: Buffer[] = [];
  let offset = 0;

  while (true) {
    const lineEnd = buf.indexOf("\r\n", offset);
    if (lineEnd === -1) return { done: false, body: Buffer.alloc(0) };

    const sizeLine = buf.subarray(offset, lineEnd).toString("latin1").split(";", 1)[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(sizeLine)) {
      return { done: false, body: Buffer.alloc(0), error: `Invalid chunk size: "${sizeLine.slice(0, 32)}"` };
    }
    const chunkSize = parseInt(sizeLine, 16);
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 0) {
      return { done: false, body: Buffer.alloc(0), error: "Chunk size out of range." };
    }
    offset = lineEnd + 2;

    if (chunkSize === 0) {
      if (buf.length < offset + 2) return { done: false, body: Buffer.alloc(0) };
      if (buf[offset] === 0x0d && buf[offset + 1] === 0x0a) {
        return { done: true, body: Buffer.concat(parts) };
      }
      const trailerEnd = buf.indexOf("\r\n\r\n", offset);
      if (trailerEnd === -1) return { done: false, body: Buffer.alloc(0) };
      return { done: true, body: Buffer.concat(parts) };
    }

    if (buf.length < offset + chunkSize + 2) {
      return { done: false, body: Buffer.alloc(0) };
    }
    if (buf[offset + chunkSize] !== 0x0d || buf[offset + chunkSize + 1] !== 0x0a) {
      return { done: false, body: Buffer.alloc(0), error: "Malformed chunk terminator." };
    }
    parts.push(buf.subarray(offset, offset + chunkSize));
    offset += chunkSize + 2;
  }
}

function executeRawHttpOnTls(
  tlsSocket: tls.TLSSocket,
  targetUrl: URL,
  options: RawRequestOptions,
  stageLabel: (stage: string) => void,
  fail: (err: unknown) => void,
  succeed: (result: HttpResult) => void
): void {
  stageLabel("HTTPS request");

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.headers)) {
    headers[k] = v;
  }
  const hasHeader = (name: string) =>
    Object.keys(headers).some((k) => k.toLowerCase() === name.toLowerCase());

  if (!hasHeader("host")) headers["Host"] = targetUrl.host;
  if (!hasHeader("user-agent")) headers["User-Agent"] = "mcpx/1.0";
  if (!hasHeader("accept-encoding")) headers["Accept-Encoding"] = "identity";
  if (!hasHeader("connection")) headers["Connection"] = "close";
  if (options.body !== undefined && !hasHeader("content-length")) {
    headers["Content-Length"] = String(Buffer.byteLength(options.body, "utf8"));
  }

  for (const [k, v] of Object.entries(headers)) {
    if (/[\r\n]/.test(k) || /[\r\n]/.test(v)) {
      fail(new Error(`Invalid CR/LF character in header "${k}".`));
      return;
    }
  }

  let headersDone = false;
  let status = 0;
  let isChunked = false;
  let contentLength: number | null = null;
  let headerChunks: Buffer[] = [];
  let headerBytes = 0;
  let bodyChunks: Buffer[] = [];
  let bodyBytes = 0;
  let ended = false;
  const maxHeaderBytes = 64 * 1024;
  const maxRawBodyBytes = MAX_RESPONSE_BYTES + 256 * 1024;

  const tryFinishFromBuffer = (isEof: boolean): boolean => {
    if (!headersDone) {
      if (isEof) fail(new Error("Connection closed before HTTP response headers were received."));
      return isEof;
    }
    if (status === 204 || status === 205 || status === 304) {
      succeed({ status, bodyText: "" });
      return true;
    }
    if (isChunked) {
      if (!isEof) {
        if (bodyBytes < 5) return false;
        const last = bodyChunks[bodyChunks.length - 1];
        const tail = last.length >= 4 ? last.subarray(last.length - 4) : Buffer.concat(bodyChunks).subarray(-4);
        if (tail[0] !== 0x0d || tail[1] !== 0x0a || tail[2] !== 0x0d || tail[3] !== 0x0a) {
          return false;
        }
      }
      const parsed = parseChunkedBody(Buffer.concat(bodyChunks));
      if (parsed.error) {
        fail(new Error(parsed.error));
        return true;
      }
      if (parsed.done) {
        if (parsed.body.length > MAX_RESPONSE_BYTES) {
          fail(new Error("Google API response exceeded 5 MB limit."));
          return true;
        }
        succeed({ status, bodyText: parsed.body.toString("utf8") });
        return true;
      }
      if (isEof) {
        fail(new Error("Incomplete chunked HTTP response from Google API."));
        return true;
      }
      return false;
    }
    if (contentLength !== null) {
      if (bodyBytes >= contentLength) {
        const body = Buffer.concat(bodyChunks).subarray(0, contentLength);
        succeed({ status, bodyText: body.toString("utf8") });
        return true;
      }
      if (isEof) {
        fail(new Error(`Incomplete HTTP response (${bodyBytes}/${contentLength} bytes).`));
        return true;
      }
      return false;
    }
    if (isEof) {
      succeed({ status, bodyText: Buffer.concat(bodyChunks).toString("utf8") });
      return true;
    }
    return false;
  };

  const handleBodyData = (chunk: Buffer): void => {
    if (chunk.length === 0) return;
    bodyBytes += chunk.length;
    if (bodyBytes > maxRawBodyBytes) {
      fail(new Error("Google API response exceeded 5 MB limit."));
      return;
    }
    bodyChunks.push(chunk);
    tryFinishFromBuffer(false);
  };

  tlsSocket.on("data", (chunk: Buffer) => {
    if (ended) return;
    if (!headersDone) {
      headerBytes += chunk.length;
      if (headerBytes > maxHeaderBytes) {
        fail(new Error("HTTP response headers exceeded 64 KB limit."));
        return;
      }
      headerChunks.push(chunk);
      const combined = Buffer.concat(headerChunks);
      const sepIdx = combined.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;

      const headerText = combined.subarray(0, sepIdx).toString("latin1");
      const leftover = combined.subarray(sepIdx + 4);
      headerChunks = [];

      const lines = headerText.split(/\r\n/);
      const statusMatch = /^HTTP\/\d\.\d\s+(\d{3})/i.exec(lines[0] ?? "");
      if (!statusMatch) {
        fail(new Error(`Invalid HTTP status line: "${(lines[0] ?? "").slice(0, 64)}"`));
        return;
      }
      status = Number(statusMatch[1]);
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(":");
        if (colon <= 0) continue;
        const name = lines[i].slice(0, colon).trim().toLowerCase();
        const val = lines[i].slice(colon + 1).trim();
        if (name === "transfer-encoding" && val.toLowerCase().includes("chunked")) {
          isChunked = true;
        } else if (name === "content-length" && /^\d+$/.test(val)) {
          contentLength = Number(val);
        }
      }
      if (contentLength !== null && contentLength > MAX_RESPONSE_BYTES) {
        fail(new Error("Google API response exceeded 5 MB limit."));
        return;
      }

      headersDone = true;
      if (status === 204 || status === 205 || status === 304) {
        ended = true;
        succeed({ status, bodyText: "" });
        return;
      }
      if (leftover.length > 0) {
        handleBodyData(leftover);
      } else if (contentLength === 0) {
        ended = true;
        succeed({ status, bodyText: "" });
      }
      return;
    }

    handleBodyData(chunk);
  });

  tlsSocket.once("end", () => {
    if (ended) return;
    ended = true;
    tryFinishFromBuffer(true);
  });

  tlsSocket.once("close", () => {
    if (ended) return;
    ended = true;
    tryFinishFromBuffer(true);
  });

  const reqHead = [
    `${options.method} ${targetUrl.pathname + targetUrl.search} HTTP/1.1`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    "",
    "",
  ].join("\r\n");

  tlsSocket.write(reqHead, "latin1");
  if (options.body !== undefined) {
    tlsSocket.write(options.body, "utf8");
  }
}

function requestViaHttpProxy(
  targetUrl: URL,
  proxyUrl: string,
  options: RawRequestOptions
): Promise<HttpResult> {
  const proxy = new URL(proxyUrl);
  if (proxy.protocol !== "http:") {
    throw new Error("Only http:// proxy URLs are supported for Search Console API (e.g. http://127.0.0.1:8080).");
  }
  const proxyHost = proxy.hostname;
  const proxyPort = proxy.port ? Number(proxy.port) : 80;
  const targetHost = targetUrl.hostname;
  const targetPort = targetUrl.port ? Number(targetUrl.port) : 443;

  return new Promise((resolve, reject) => {
    let settled = false;
    let stage = "proxy CONNECT";
    let rawSocket: net.Socket | null = null;
    let activeSocket: tls.TLSSocket | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (activeSocket && !activeSocket.destroyed) activeSocket.destroy();
      if (rawSocket && !rawSocket.destroyed) rawSocket.destroy();
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg = rawMsg.startsWith("[")
        ? rawMsg
        : `[${stage}] ${targetHost}:${targetPort} via ${proxyUrl}: ${rawMsg}`;
      reject(new Error(msg));
    };

    const succeed = (result: HttpResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const timer = setTimeout(() => {
      fail(new Error(`Timed out after ${options.timeoutMs}ms.`));
    }, options.timeoutMs);

    const socket = net.connect({ host: proxyHost, port: proxyPort });
    rawSocket = socket;
    socket.setNoDelay(true);
    socket.on("error", fail);

    socket.once("connect", () => {
      if (settled) return;
      const lines = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
        "Proxy-Connection: Keep-Alive",
      ];
      if (proxy.username || proxy.password) {
        const creds = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
        lines.push(`Proxy-Authorization: Basic ${Buffer.from(creds, "utf8").toString("base64")}`);
      }
      socket.write(lines.join("\r\n") + "\r\n\r\n", "latin1");
    });

    const connectChunks: Buffer[] = [];
    let connectBytes = 0;

    const onConnectData = (chunk: Buffer) => {
      if (settled) return;
      connectBytes += chunk.length;
      if (connectBytes > 16 * 1024) {
        fail(new Error("Proxy CONNECT response headers exceeded 16 KB."));
        return;
      }
      connectChunks.push(chunk);
      const combined = Buffer.concat(connectChunks);
      const sepIdx = combined.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;

      socket.removeListener("data", onConnectData);
      socket.removeListener("end", onConnectEnd);
      socket.pause();

      const headerText = combined.subarray(0, sepIdx).toString("latin1");
      const leftover = combined.subarray(sepIdx + 4);
      const statusLine = headerText.split(/\r\n/, 1)[0] ?? "";
      const match = /^HTTP\/\d\.\d\s+(\d{3})/i.exec(statusLine);
      if (!match || Number(match[1]) !== 200) {
        fail(new Error(`Proxy CONNECT failed: ${statusLine || "empty response"}`));
        return;
      }

      if (leftover.length > 0) {
        socket.unshift(leftover);
      }

      stage = "TLS handshake";
      const tlsSocket = tls.connect({
        socket,
        ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
        ALPNProtocols: ["http/1.1"],
      });
      activeSocket = tlsSocket;
      tlsSocket.on("error", fail);

      tlsSocket.once("secureConnect", () => {
        if (settled) return;
        executeRawHttpOnTls(
          tlsSocket,
          targetUrl,
          options,
          (nextStage) => {
            stage = nextStage;
          },
          fail,
          succeed
        );
      });
    };

    const onConnectEnd = () => {
      if (!settled && stage === "proxy CONNECT") {
        fail(new Error("Proxy closed connection before completing CONNECT."));
      }
    };

    socket.on("data", onConnectData);
    socket.once("end", onConnectEnd);
  });
}

function requestDirectHttps(
  targetUrl: URL,
  options: RawRequestOptions
): Promise<HttpResult> {
  const targetHost = targetUrl.hostname;
  const targetPort = targetUrl.port ? Number(targetUrl.port) : 443;

  return new Promise((resolve, reject) => {
    let settled = false;
    let stage = "TLS handshake";
    let activeSocket: tls.TLSSocket | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (activeSocket && !activeSocket.destroyed) activeSocket.destroy();
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg = rawMsg.startsWith("[")
        ? rawMsg
        : `[${stage}] ${targetHost}:${targetPort} (direct): ${rawMsg}`;
      reject(new Error(msg));
    };

    const succeed = (result: HttpResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const timer = setTimeout(() => {
      fail(new Error(`Timed out after ${options.timeoutMs}ms.`));
    }, options.timeoutMs);

    const tlsSocket = tls.connect({
      host: targetHost,
      port: targetPort,
      ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
      ALPNProtocols: ["http/1.1"],
    });
    activeSocket = tlsSocket;
    tlsSocket.setNoDelay(true);
    tlsSocket.on("error", fail);

    tlsSocket.once("secureConnect", () => {
      if (settled) return;
      executeRawHttpOnTls(
        tlsSocket,
        targetUrl,
        options,
        (nextStage) => {
          stage = nextStage;
        },
        fail,
        succeed
      );
    });
  });
}

async function sendHttpsRequest(
  urlStr: string,
  options: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<HttpResult> {
  const targetUrl = new URL(urlStr);
  const proxyUrl = (await resolveEffectiveProxy(loadConfig())).url;
  const reqOpts = {
    method: options.method,
    headers: options.headers ?? {},
    body: options.body,
    timeoutMs: options.timeoutMs ?? 25_000,
  };
  if (proxyUrl && proxyUrl.trim()) {
    return requestViaHttpProxy(targetUrl, proxyUrl.trim(), reqOpts);
  }
  return requestDirectHttps(targetUrl, reqOpts);
}

function extractApiError(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: string | { message?: string; status?: string };
      error_description?: string;
    };
    if (typeof parsed.error === "object" && parsed.error?.message) {
      return `HTTP ${status}: ${parsed.error.message}`;
    }
    if (typeof parsed.error_description === "string" && parsed.error_description) {
      return `HTTP ${status}: ${parsed.error_description}`;
    }
    if (typeof parsed.error === "string" && parsed.error) {
      return `HTTP ${status}: ${parsed.error}`;
    }
  } catch {
  }
  const snippet = bodyText.trim().slice(0, 300);
  return snippet ? `HTTP ${status}: ${snippet}` : `HTTP ${status}`;
}

function buildServiceAccountJwt(key: ServiceAccountKey, scopes: string[]): string {
  const tokenUri = key.token_uri ?? DEFAULT_TOKEN_URI;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: key.client_email,
      scope: scopes.join(" "),
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
    "utf8"
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createSign("RSA-SHA256")
    .update(signingInput, "utf8")
    .sign(key.private_key, "base64url");
  return `${signingInput}.${signature}`;
}

async function getAccessToken(gsc: GscConfig, scopes: string[]): Promise<string> {
  if (!fs.existsSync(gsc.keyFile)) {
    throw new Error(`Service account key file missing: ${gsc.keyFile}`);
  }
  const realKey = fs.realpathSync(gsc.keyFile);
  const realSecrets = fs.realpathSync(SECRETS_DIR);
  if (!isSameOrInside(realKey, realSecrets)) {
    throw new Error(`Blocked: GSC key file must reside inside mcpx secrets directory (${SECRETS_DIR}).`);
  }

  const stat = fs.statSync(realKey);
  const cacheKey = `${realKey}::${scopes.join(" ")}::${stat.mtimeMs}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt - 5 * 60_000) {
    return cached.accessToken;
  }

  const key = loadAndValidateKeyFile(realKey);
  const jwt = buildServiceAccountJwt(key, scopes);
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: jwt,
  }).toString();

  const gscEndpoints = loadConfig().gsc;
  const res = await sendHttpsRequest(key.token_uri ?? gscEndpoints.tokenUri ?? DEFAULT_TOKEN_URI, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: form,
    timeoutMs: 25_000,
  });

  if (res.status < 200 || res.status >= 300) {
    const errMsg = extractApiError(res.status, res.bodyText);
    throw new Error(`Google OAuth token exchange failed (${errMsg}). Check system clock and service account key.`);
  }

  const parsed = JSON.parse(res.bodyText) as { access_token?: string; expires_in?: number };
  if (!parsed.access_token) {
    throw new Error("Google OAuth response did not include access_token.");
  }
  const expiresInSec = Number(parsed.expires_in) || 3600;
  tokenCache.set(cacheKey, {
    accessToken: parsed.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
  });
  return parsed.access_token;
}

async function gscJsonRequest<T>(
  gsc: GscConfig,
  scopes: string[],
  method: "GET" | "POST" | "PUT" | "DELETE",
  apiPath: string,
  bodyObj?: unknown,
  timeoutMs = 25_000
): Promise<T> {
  const token = await getAccessToken(gsc, scopes);
  const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const apiBase = (loadConfig().gsc.apiBase || GSC_API_BASE).replace(/\/+$/, "");
  const res = await sendHttpsRequest(`${apiBase}${apiPath}`, {
    method,
    headers,
    body,
    timeoutMs,
  });

  if (res.status < 200 || res.status >= 300) {
    const msg = extractApiError(res.status, res.bodyText);
    if (res.status === 403) {
      throw new Error(`${msg} (Check Search Console user permissions for ${gsc.serviceEmail} and that Search Console API is enabled.)`);
    }
    throw new Error(msg);
  }

  if (res.status === 204 || !res.bodyText.trim()) {
    return {} as T;
  }
  return JSON.parse(res.bodyText) as T;
}

export async function listGscSites(gsc: GscConfig, scopes: string[]): Promise<GscSiteEntry[]> {
  const data = await gscJsonRequest<{ siteEntry?: GscSiteEntry[] }>(
    gsc,
    scopes,
    "GET",
    "/webmasters/v3/sites"
  );
  return Array.isArray(data.siteEntry) ? data.siteEntry : [];
}

export async function querySearchAnalytics(
  gsc: GscConfig,
  scopes: string[],
  body: Record<string, unknown>
): Promise<GscAnalyticsResponse> {
  const encodedSite = encodeURIComponent(gsc.siteUrl);
  return gscJsonRequest<GscAnalyticsResponse>(
    gsc,
    scopes,
    "POST",
    `/webmasters/v3/sites/${encodedSite}/searchAnalytics/query`,
    body
  );
}

export async function inspectGscUrl(
  gsc: GscConfig,
  scopes: string[],
  inspectionUrl: string,
  languageCode = "en-US"
): Promise<GscInspectionResponse> {
  const safeUrl = assertUrlMatchesSite(inspectionUrl, gsc.siteUrl);
  return gscJsonRequest<GscInspectionResponse>(
    gsc,
    scopes,
    "POST",
    "/v1/urlInspection/index:inspect",
    {
      inspectionUrl: safeUrl,
      siteUrl: gsc.siteUrl,
      languageCode,
    },
    35_000
  );
}

export async function listGscSitemaps(gsc: GscConfig, scopes: string[]): Promise<GscSitemap[]> {
  const encodedSite = encodeURIComponent(gsc.siteUrl);
  const data = await gscJsonRequest<{ sitemap?: GscSitemap[] }>(
    gsc,
    scopes,
    "GET",
    `/webmasters/v3/sites/${encodedSite}/sitemaps`
  );
  return Array.isArray(data.sitemap) ? data.sitemap : [];
}

export async function getGscSitemap(
  gsc: GscConfig,
  scopes: string[],
  feedpath: string
): Promise<GscSitemap> {
  const safeFeed = assertUrlMatchesSite(feedpath, gsc.siteUrl);
  const encodedSite = encodeURIComponent(gsc.siteUrl);
  const encodedFeed = encodeURIComponent(safeFeed);
  return gscJsonRequest<GscSitemap>(
    gsc,
    scopes,
    "GET",
    `/webmasters/v3/sites/${encodedSite}/sitemaps/${encodedFeed}`
  );
}

export async function submitGscSitemap(
  gsc: GscConfig,
  scopes: string[],
  feedpath: string
): Promise<void> {
  const safeFeed = assertUrlMatchesSite(feedpath, gsc.siteUrl);
  const encodedSite = encodeURIComponent(gsc.siteUrl);
  const encodedFeed = encodeURIComponent(safeFeed);
  await gscJsonRequest<Record<string, never>>(
    gsc,
    scopes,
    "PUT",
    `/webmasters/v3/sites/${encodedSite}/sitemaps/${encodedFeed}`
  );
}