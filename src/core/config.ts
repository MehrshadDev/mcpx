import fs from "node:fs";
import { z } from "zod";
import { CONFIG_FILE, ensureRuntimeDirs, REGISTRY_FILE } from "./paths.js";

export const ALLOWED_FUNNEL_PORTS = new Set([443, 8443, 10000]);
export const DEFAULT_GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
export const DEFAULT_GSC_API_BASE = "https://searchconsole.googleapis.com";

export const ExposureModeSchema = z.enum(["tailscale", "local", "custom"]);
export type ExposureMode = z.infer<typeof ExposureModeSchema>;

export function validateProxyValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "none" || trimmed.toLowerCase() === "direct") {
    return "none";
  }
  if (trimmed.toLowerCase() === "auto") {
    return "auto";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid proxy setting "${raw}". Use "none", "auto", or an http:// / https:// URL (e.g. http://127.0.0.1:8080).`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported proxy protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  return trimmed;
}

export const ProxySettingSchema = z
  .string()
  .default("none")
  .transform((v, ctx) => {
    try {
      return validateProxyValue(v);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : String(err),
      });
      return z.NEVER;
    }
  });

export const AuthConfigSchema = z.object({
  requireToken: z.boolean().default(true),
  requireTokenOnPublic: z.boolean().default(true),
  apiKeyHash: z.string().length(64).nullable().optional().default(null),
});

export const TailscaleConfigSchema = z.object({
  funnelPort: z
    .number()
    .int()
    .refine((p) => ALLOWED_FUNNEL_PORTS.has(p), {
      message: "Tailscale Funnel port must be one of: 443, 8443, 10000.",
    })
    .default(8443),
  binaryPath: z.string().nullable().default(null),
});

export const GscEndpointsSchema = z.object({
  tokenUri: z.string().url().default(DEFAULT_GOOGLE_TOKEN_URI),
  apiBase: z.string().url().default(DEFAULT_GSC_API_BASE),
});

export const ConfigSchema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z.number().int().min(1024).max(65535).default(8787),
  mode: ExposureModeSchema.default("tailscale"),
  publicUrl: z.string().nullable().default(null),
  proxy: ProxySettingSchema,
  rateLimitPerMin: z.number().int().min(10).max(600).default(120),
  auth: AuthConfigSchema.default({
    requireToken: true,
    requireTokenOnPublic: true,
    apiKeyHash: null,
  }),
  tailscale: TailscaleConfigSchema.default({
    funnelPort: 8443,
    binaryPath: null,
  }),
  gsc: GscEndpointsSchema.default({
    tokenUri: DEFAULT_GOOGLE_TOKEN_URI,
    apiBase: DEFAULT_GSC_API_BASE,
  }),
});

export type McpxConfig = z.infer<typeof ConfigSchema>;

export function getDefaultConfig(): McpxConfig {
  return ConfigSchema.parse({});
}

export function configExists(): boolean {
  return fs.existsSync(CONFIG_FILE);
}

function readLegacyRegistrySettings(): Partial<McpxConfig> {
  if (!fs.existsSync(REGISTRY_FILE)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf8")) as Record<string, unknown>;
    const partial: Partial<McpxConfig> = {};
    if (typeof raw.host === "string") partial.host = raw.host;
    if (typeof raw.port === "number") partial.port = raw.port;
    if (typeof raw.publicUrl === "string" || raw.publicUrl === null) partial.publicUrl = raw.publicUrl;
    if (typeof raw.proxyUrl === "string" && raw.proxyUrl.trim()) partial.proxy = raw.proxyUrl.trim();
    if (typeof raw.rateLimitPerMin === "number") partial.rateLimitPerMin = raw.rateLimitPerMin;
    return partial;
  } catch {
    return {};
  }
}

export function loadConfig(): McpxConfig {
  ensureRuntimeDirs();
  if (!fs.existsSync(CONFIG_FILE)) {
    const merged = ConfigSchema.parse(readLegacyRegistrySettings());
    return merged;
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  return ConfigSchema.parse(raw);
}

export function saveConfig(config: McpxConfig): void {
  ensureRuntimeDirs();
  const validated = ConfigSchema.parse(config);
  const tmpFile = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(validated, null, 2) + "\n", "utf8");
  fs.renameSync(tmpFile, CONFIG_FILE);
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(CONFIG_FILE, 0o600);
    } catch {
    }
  }
}

export function isAuthRequired(config: McpxConfig): boolean {
  if (config.mode === "tailscale" || config.mode === "custom") {
    return config.auth.requireTokenOnPublic !== false;
  }
  return config.auth.requireToken !== false;
}

export function getHubBaseUrl(config: Pick<McpxConfig, "publicUrl" | "host" | "port">): string {
  if (config.publicUrl && config.publicUrl.trim()) {
    return config.publicUrl.trim().replace(/\/+$/, "");
  }
  return `http://${config.host}:${config.port}`;
}

export function getEndpointUrl(
  config: Pick<McpxConfig, "publicUrl" | "host" | "port">,
  slug: string
): string {
  return `${getHubBaseUrl(config)}/mcp/${slug}`;
}
