import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { execa } from "execa";
import { ALLOWED_FUNNEL_PORTS, type McpxConfig } from "./config.js";
import { isWslEnvironment } from "./paths.js";

export const DEFAULT_NO_PROXY = "127.0.0.1,localhost,::1";
export const DEFAULT_FUNNEL_PORT = 8443;
export const AUTO_PROXY_PORTS = [10808, 7890, 2080] as const;

export type ProxySource = "direct" | "env" | "config" | "auto";

export interface EffectiveProxy {
  url: string | null;
  source: ProxySource;
  setting: string;
  label: string;
}

export function maskProxyUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) {
      u.username = "***";
      u.password = "***";
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return rawUrl;
  }
}

export function readSystemProxyEnv(): { url: string; key: string } | null {
  const keys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  for (const key of keys) {
    const val = process.env[key]?.trim();
    if (val) return { url: val, key };
  }
  return null;
}

export function formatProxySummary(effective: EffectiveProxy): string {
  if (!effective.url) return "direct (no proxy)";
  const masked = maskProxyUrl(effective.url);
  if (effective.source === "env") return `${masked} (from system env ${effective.label})`;
  if (effective.source === "auto") return `${masked} (auto-detected)`;
  return `${masked} (from config)`;
}

export async function probeCommonProxyPorts(timeoutMs = 500): Promise<string[]> {
  const checks = AUTO_PROXY_PORTS.map(async (port) => {
    const candidate = `http://127.0.0.1:${port}`;
    const ok = await isProxyReachable(candidate, timeoutMs);
    return ok ? candidate : null;
  });
  const results = await Promise.all(checks);
  return results.filter((u): u is string => u !== null);
}

export async function resolveEffectiveProxy(
  config: Pick<McpxConfig, "proxy">
): Promise<EffectiveProxy> {
  const setting = (config.proxy ?? "none").trim() || "none";
  const lower = setting.toLowerCase();

  if (lower === "auto") {
    const found = await probeCommonProxyPorts(500);
    if (found.length > 0) {
      return {
        url: found[0],
        source: "auto",
        setting,
        label: found[0],
      };
    }
    const envProxy = readSystemProxyEnv();
    if (envProxy) {
      return {
        url: envProxy.url,
        source: "env",
        setting,
        label: envProxy.key,
      };
    }
    return {
      url: null,
      source: "direct",
      setting,
      label: "auto (no local proxy port found, using direct)",
    };
  }

  if (lower === "none" || lower === "direct") {
    const envProxy = readSystemProxyEnv();
    if (envProxy) {
      return {
        url: envProxy.url,
        source: "env",
        setting,
        label: envProxy.key,
      };
    }
    return {
      url: null,
      source: "direct",
      setting,
      label: "direct",
    };
  }

  return {
    url: setting,
    source: "config",
    setting,
    label: setting,
  };
}

export function resolveEffectiveProxySync(
  config: Pick<McpxConfig, "proxy">
): EffectiveProxy {
  const setting = (config.proxy ?? "none").trim() || "none";
  const lower = setting.toLowerCase();

  if (lower !== "none" && lower !== "direct" && lower !== "auto") {
    return { url: setting, source: "config", setting, label: setting };
  }
  const envProxy = readSystemProxyEnv();
  if (envProxy) {
    return { url: envProxy.url, source: "env", setting, label: envProxy.key };
  }
  return { url: null, source: "direct", setting, label: "direct" };
}

function isExecutableInPath(binName: string): boolean {
  const pathEnv = process.env.PATH ?? process.env.Path ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = pathEnv.split(sep).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, binName);
    if (fs.existsSync(full)) return true;
  }
  return false;
}

export function getTailscaleCandidates(configBinaryPath?: string | null): string[] {
  const out: string[] = [];
  const push = (val?: string | null) => {
    if (val && val.trim() && !out.includes(val.trim())) out.push(val.trim());
  };

  push(process.env.MCPX_TAILSCALE_BIN);
  push(configBinaryPath);

  if (process.platform === "win32") {
    push(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"));
    push(
      path.join(
        process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
        "Tailscale",
        "tailscale.exe"
      )
    );
    push("tailscale.exe");
    push("tailscale");
  } else if (isWslEnvironment()) {
    push("tailscale");
    push("tailscale.exe");
    push("/usr/bin/tailscale");
    push("/usr/local/bin/tailscale");
    push("/mnt/c/Program Files/Tailscale/tailscale.exe");
    push("/mnt/c/Program Files (x86)/Tailscale/tailscale.exe");
  } else {
    push("tailscale");
    push("/usr/bin/tailscale");
    push("/usr/local/bin/tailscale");
  }

  return out;
}

export function resolveTailscaleBin(configBinaryPath?: string | null): string {
  const candidates = getTailscaleCandidates(configBinaryPath);
  for (const candidate of candidates) {
    const isBareName = !candidate.includes("/") && !candidate.includes("\\");
    if (isBareName) {
      if (isExecutableInPath(candidate)) return candidate;
    } else if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return process.platform === "win32" ? "tailscale.exe" : "tailscale";
}

export interface TailscaleInstallHint {
  platformLabel: string;
  installCmd: string;
  installArgs: string[];
  displayCommand: string;
  loginCommand: string;
  docsUrl: string;
  canRunAutomatically: boolean;
}

export function getTailscaleInstallHint(): TailscaleInstallHint {
  if (process.platform === "win32") {
    return {
      platformLabel: "Windows",
      installCmd: "winget",
      installArgs: ["install", "--id", "Tailscale.Tailscale", "-e"],
      displayCommand: "winget install --id Tailscale.Tailscale -e",
      loginCommand: "tailscale up",
      docsUrl: "https://tailscale.com/download/windows",
      canRunAutomatically: true,
    };
  }
  if (process.platform === "darwin") {
    return {
      platformLabel: "macOS",
      installCmd: "brew",
      installArgs: ["install", "--cask", "tailscale"],
      displayCommand: "brew install --cask tailscale",
      loginCommand: "tailscale up",
      docsUrl: "https://tailscale.com/download/mac",
      canRunAutomatically: true,
    };
  }
  if (isWslEnvironment()) {
    return {
      platformLabel: "WSL 2",
      installCmd: "sh",
      installArgs: ["-c", "curl -fsSL https://tailscale.com/install.sh | sh"],
      displayCommand: "curl -fsSL https://tailscale.com/install.sh | sh",
      loginCommand: "sudo tailscale up (or install Tailscale for Windows and use tailscale.exe)",
      docsUrl: "https://tailscale.com/kb/1133/windows-wsl2",
      canRunAutomatically: true,
    };
  }
  return {
    platformLabel: "Linux",
    installCmd: "sh",
    installArgs: ["-c", "curl -fsSL https://tailscale.com/install.sh | sh"],
    displayCommand: "curl -fsSL https://tailscale.com/install.sh | sh",
    loginCommand: "sudo tailscale up",
    docsUrl: "https://tailscale.com/download/linux",
    canRunAutomatically: true,
  };
}

export function resolveFunnelPort(
  publicUrl: string | null,
  override?: number | string,
  configDefault = DEFAULT_FUNNEL_PORT
): number {
  if (override !== undefined && String(override).trim() !== "") {
    const parsed = Number(override);
    if (!Number.isInteger(parsed) || !ALLOWED_FUNNEL_PORTS.has(parsed)) {
      throw new Error("Invalid funnel port (Tailscale Funnel supports: 443, 8443, 10000).");
    }
    return parsed;
  }

  if (publicUrl && publicUrl.trim()) {
    try {
      const url = new URL(publicUrl.trim());
      if (url.port) {
        const parsed = Number(url.port);
        if (ALLOWED_FUNNEL_PORTS.has(parsed)) {
          return parsed;
        }
      }
    } catch {
    }
  }

  return ALLOWED_FUNNEL_PORTS.has(configDefault) ? configDefault : DEFAULT_FUNNEL_PORT;
}

export function formatPublicUrl(dnsName: string, funnelPort: number): string {
  const host = dnsName.replace(/\.+$/, "");
  return funnelPort === 443 ? `https://${host}` : `https://${host}:${funnelPort}`;
}

export function parseProxyTarget(proxyUrl: string): { host: string; port: number } {
  const parsed = new URL(proxyUrl);
  const host = parsed.hostname;
  const port = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === "https:"
      ? 443
      : 80;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid proxy URL: ${proxyUrl}`);
  }
  return { host, port };
}

export function isProxyReachable(proxyUrl: string, timeoutMs = 1500): Promise<boolean> {
  let target: { host: string; port: number };
  try {
    target = parseProxyTarget(proxyUrl);
  } catch {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: target.host, port: target.port });
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

export function buildProxyEnv(proxyUrl: string | null): Record<string, string> {
  if (!proxyUrl) return {};
  const existingNoProxy = process.env.NO_PROXY || process.env.no_proxy;
  const noProxy = existingNoProxy
    ? Array.from(
        new Set([...existingNoProxy.split(","), ...DEFAULT_NO_PROXY.split(",")].map((s) => s.trim()).filter(Boolean))
      ).join(",")
    : DEFAULT_NO_PROXY;
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

export function applyProxyEnvToProcess(proxyUrl: string | null): void {
  const vars = buildProxyEnv(proxyUrl);
  for (const [k, v] of Object.entries(vars)) {
    process.env[k] = v;
  }
}

export interface OutboundConnectivityResult {
  ok: boolean;
  latencyMs: number;
  statusCode: number | null;
  viaProxy: string | null;
  error: string | null;
}

export function testNodeOutboundConnectivity(
  proxyUrl: string | null,
  targetUrlStr = "https://oauth2.googleapis.com",
  timeoutMs = 5000
): Promise<OutboundConnectivityResult> {
  const start = Date.now();
  let targetUrl: URL;
  try {
    targetUrl = new URL(targetUrlStr);
  } catch {
    return Promise.resolve({
      ok: false,
      latencyMs: 0,
      statusCode: null,
      viaProxy: proxyUrl,
      error: `Invalid probe URL: ${targetUrlStr}`,
    });
  }

  const targetHost = targetUrl.hostname;
  const targetPort = targetUrl.port ? Number(targetUrl.port) : 443;

  return new Promise((resolve) => {
    let settled = false;
    let rawSocket: net.Socket | null = null;
    let tlsSocket: tls.TLSSocket | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (tlsSocket && !tlsSocket.destroyed) tlsSocket.destroy();
      if (rawSocket && !rawSocket.destroyed) rawSocket.destroy();
    };

    const done = (res: Omit<OutboundConnectivityResult, "latencyMs" | "viaProxy">) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ...res,
        latencyMs: Date.now() - start,
        viaProxy: proxyUrl ? maskProxyUrl(proxyUrl) : null,
      });
    };

    const timer = setTimeout(() => {
      done({ ok: false, statusCode: null, error: `Timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    const runHeadRequest = (sock: tls.TLSSocket) => {
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("latin1");
        const lineEnd = buf.indexOf("\r\n");
        if (lineEnd !== -1) {
          const line = buf.slice(0, lineEnd);
          const m = /^HTTP\/\d\.\d\s+(\d{3})/i.exec(line);
          if (m) {
            done({ ok: true, statusCode: Number(m[1]), error: null });
          } else {
            done({ ok: false, statusCode: null, error: `Unexpected HTTP status: ${line.slice(0, 64)}` });
          }
        }
      });
      sock.once("end", () => {
        if (!settled) done({ ok: false, statusCode: null, error: "Connection closed before HTTP response" });
      });
      sock.write(
        `HEAD / HTTP/1.1\r\nHost: ${targetUrl.host}\r\nUser-Agent: mcpx-doctor/1.0\r\nConnection: close\r\n\r\n`,
        "latin1"
      );
    };

    if (proxyUrl) {
      let proxy: URL;
      try {
        proxy = new URL(proxyUrl);
      } catch {
        done({ ok: false, statusCode: null, error: `Invalid proxy URL: ${proxyUrl}` });
        return;
      }
      if (proxy.protocol !== "http:") {
        done({
          ok: false,
          statusCode: null,
          error: `Only http:// proxy URLs are supported for Node probe (got ${proxy.protocol})`,
        });
        return;
      }
      const pHost = proxy.hostname;
      const pPort = proxy.port ? Number(proxy.port) : 80;
      const socket = net.connect({ host: pHost, port: pPort });
      rawSocket = socket;
      socket.once("error", (err) => done({ ok: false, statusCode: null, error: err.message }));
      socket.once("connect", () => {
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
      let connectBuf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        connectBuf = Buffer.concat([connectBuf, chunk]);
        const sep = connectBuf.indexOf("\r\n\r\n");
        if (sep === -1) return;
        socket.removeListener("data", onData);
        const statusLine = connectBuf.subarray(0, sep).toString("latin1").split("\r\n", 1)[0] ?? "";
        const m = /^HTTP\/\d\.\d\s+(\d{3})/i.exec(statusLine);
        if (!m || Number(m[1]) !== 200) {
          done({ ok: false, statusCode: null, error: `Proxy CONNECT failed: ${statusLine || "empty"}` });
          return;
        }
        const leftover = connectBuf.subarray(sep + 4);
        if (leftover.length > 0) socket.unshift(leftover);
        const tsock = tls.connect({
          socket,
          ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
          ALPNProtocols: ["http/1.1"],
        });
        tlsSocket = tsock;
        tsock.once("error", (err) => done({ ok: false, statusCode: null, error: err.message }));
        tsock.once("secureConnect", () => runHeadRequest(tsock));
      };
      socket.on("data", onData);
      return;
    }

    const tsock = tls.connect({
      host: targetHost,
      port: targetPort,
      ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
      ALPNProtocols: ["http/1.1"],
    });
    tlsSocket = tsock;
    tsock.once("error", (err) => done({ ok: false, statusCode: null, error: err.message }));
    tsock.once("secureConnect", () => runHeadRequest(tsock));
  });
}

export async function testLocalHubHealth(
  host: string,
  port: number,
  timeoutMs = 2000
): Promise<{ ok: boolean; error: string | null }> {
  const url = `http://${host}:${port}/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = (await res.json()) as { status?: string; service?: string };
    return {
      ok: body.status === "ok" && body.service === "mcpx-hub",
      error: body.status === "ok" ? null : "Unexpected /health payload",
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

export interface TailscaleStatusInfo {
  installed: boolean;
  running: boolean;
  binary: string;
  backendState: string | null;
  dnsName: string | null;
  publicUrl: string | null;
  error: string | null;
}

export async function getTailscaleStatus(
  proxyUrl: string | null,
  funnelPort = DEFAULT_FUNNEL_PORT,
  configBinaryPath?: string | null
): Promise<TailscaleStatusInfo> {
  const tailscaleBin = resolveTailscaleBin(configBinaryPath);
  try {
    const result = await execa(tailscaleBin, ["status", "--json"], {
      stdin: "ignore",
      timeout: 8000,
      windowsHide: true,
      env: { ...process.env, ...buildProxyEnv(proxyUrl) },
    });
    const out = typeof result.stdout === "string" ? result.stdout.trim() : "";
    const parsed = JSON.parse(out) as {
      BackendState?: string;
      Self?: { DNSName?: string };
    };
    const backendState = parsed.BackendState ?? null;
    const rawDns = parsed.Self?.DNSName ?? "";
    const dnsName = rawDns.replace(/\.+$/, "") || null;
    return {
      installed: true,
      running: backendState === "Running",
      binary: tailscaleBin,
      backendState,
      dnsName,
      publicUrl: dnsName ? formatPublicUrl(dnsName, funnelPort) : null,
      error: null,
    };
  } catch (err) {
    const code = (err as { code?: string }).code;
    const stderr = (err as { stderr?: string }).stderr;
    const msg = err instanceof Error ? err.message : String(err);
    const errText = typeof stderr === "string" && stderr.trim() ? stderr.trim() : msg;
    const isMissing =
      code === "ENOENT" ||
      /not recognized as an internal or external command/i.test(errText);
    if (isMissing) {
      return {
        installed: false,
        running: false,
        binary: tailscaleBin,
        backendState: null,
        dnsName: null,
        publicUrl: null,
        error: "Tailscale CLI not found in PATH or standard locations",
      };
    }
    return {
      installed: true,
      running: false,
      binary: tailscaleBin,
      backendState: null,
      dnsName: null,
      publicUrl: null,
      error: errText,
    };
  }
}

export async function enableTailscaleFunnel(
  port: number,
  proxyUrl: string | null,
  funnelPort = DEFAULT_FUNNEL_PORT,
  configBinaryPath?: string | null
): Promise<{ ok: boolean; output: string }> {
  const tailscaleBin = resolveTailscaleBin(configBinaryPath);
  try {
    const result = await execa(
      tailscaleBin,
      ["funnel", "--bg", `--https=${funnelPort}`, String(port)],
      {
        all: true,
        reject: false,
        stdin: "ignore",
        timeout: 25_000,
        windowsHide: true,
        env: { ...process.env, ...buildProxyEnv(proxyUrl) },
      }
    );
    const output = typeof result.all === "string"
      ? result.all.trim()
      : [result.stdout, result.stderr].filter((s) => typeof s === "string" && s.length > 0).join("\n").trim();
    return { ok: result.exitCode === 0, output };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

export async function disableTailscaleFunnel(
  proxyUrl: string | null,
  funnelPort = DEFAULT_FUNNEL_PORT,
  configBinaryPath?: string | null
): Promise<{ ok: boolean; output: string }> {
  const tailscaleBin = resolveTailscaleBin(configBinaryPath);
  try {
    const result = await execa(
      tailscaleBin,
      ["funnel", `--https=${funnelPort}`, "off"],
      {
        all: true,
        reject: false,
        stdin: "ignore",
        timeout: 15_000,
        windowsHide: true,
        env: { ...process.env, ...buildProxyEnv(proxyUrl) },
      }
    );
    const output = typeof result.all === "string"
      ? result.all.trim()
      : [result.stdout, result.stderr].filter((s) => typeof s === "string" && s.length > 0).join("\n").trim();
    return { ok: result.exitCode === 0, output };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}
