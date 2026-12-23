import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ensureRuntimeDirs, parseWslUncPath, REGISTRY_FILE, SECRETS_DIR } from "./paths.js";
import type { McpxConfig } from "./config.js";
import type { ProjectProfile } from "./profiles.js";

export { getEndpointUrl } from "./config.js";

export const PermissionSchema = z.enum(["read", "write", "exec"]);
export type Permission = z.infer<typeof PermissionSchema>;

export const ProfileSchema = z.enum([
  "laravel-react",
  "laravel",
  "wordpress",
  "node-web",
  "python",
  "generic",
  "gsc",
]);

export const RuntimeSchema = z.enum(["windows", "wsl", "linux"]);
export type ProjectRuntime = z.infer<typeof RuntimeSchema>;

export const GscConfigSchema = z.object({
  siteUrl: z.string().min(4),
  keyFile: z.string().min(3),
  serviceEmail: z.string().min(3),
});
export type GscConfig = z.infer<typeof GscConfigSchema>;

const SlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/);

export const ProjectEntrySchema = z.object({
  slug: SlugSchema,
  kind: z.enum(["project", "gsc"]).default("project"),
  rootPath: z.string().min(1),
  runtime: RuntimeSchema.default("windows"),
  wslDistro: z.string().nullable().default(null),
  wslPath: z.string().nullable().default(null),
  useSail: z.boolean().default(false),
  profile: ProfileSchema,
  permissions: z.array(PermissionSchema).min(1),
  gsc: GscConfigSchema.nullable().default(null),
  linkedGsc: z.array(SlugSchema).default([]),
  enabled: z.boolean().default(true),
  tokenHash: z.string().length(64),
  tokenPreview: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().nullable().default(null),
});

export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;

export const RegistrySchema = z.object({
  projects: z.record(z.string(), ProjectEntrySchema).default({}),
});

export type Registry = z.infer<typeof RegistrySchema>;

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateToken(): { rawToken: string; tokenHash: string; tokenPreview: string } {
  const rawToken = "mcpx_" + crypto.randomBytes(24).toString("hex");
  return {
    rawToken,
    tokenHash: hashToken(rawToken),
    tokenPreview: rawToken.slice(0, 12) + "...",
  };
}

export function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "project";
}

export function normalizeSiteUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Site URL cannot be empty.");
  if (/^sc-domain:/i.test(trimmed)) {
    const domain = trimmed
      .slice("sc-domain:".length)
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .replace(/\.+$/, "")
      .toLowerCase();
    if (!domain || !domain.includes(".") || /\s/.test(domain)) {
      throw new Error(`Invalid domain property: ${raw}. Example: sc-domain:example.com`);
    }
    return `sc-domain:${domain}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid site URL: ${raw}. Use sc-domain:example.com or https://example.com/`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Site URL must use http://, https://, or sc-domain:.");
  }
  if (!parsed.pathname.endsWith("/")) {
    parsed.pathname += "/";
  }
  return parsed.toString();
}

export function loadRegistry(): Registry {
  ensureRuntimeDirs();
  if (!fs.existsSync(REGISTRY_FILE)) {
    const initial = RegistrySchema.parse({});
    saveRegistry(initial);
    return initial;
  }
  const raw = JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf8")) as Record<string, unknown>;
  return RegistrySchema.parse({ projects: raw.projects ?? {} });
}

export function saveRegistry(registry: Registry): void {
  ensureRuntimeDirs();
  const validated = RegistrySchema.parse(registry);
  const tmpFile = `${REGISTRY_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(validated, null, 2) + "\n", "utf8");
  fs.renameSync(tmpFile, REGISTRY_FILE);
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(REGISTRY_FILE, 0o600);
    } catch {
    }
  }
}

export function isProjectActive(project: ProjectEntry): { active: boolean; reason?: string } {
  if (!project.enabled) return { active: false, reason: "paused" };
  if (project.expiresAt && Date.now() > Date.parse(project.expiresAt)) {
    return { active: false, reason: "expired" };
  }
  return { active: true };
}

export function verifyHashTimingSafe(expectedHashHex: string, rawToken: string): boolean {
  const providedHash = Buffer.from(hashToken(rawToken), "hex");
  const expectedHash = Buffer.from(expectedHashHex, "hex");
  if (providedHash.length !== expectedHash.length || expectedHash.length === 0) return false;
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

export function verifyProjectToken(project: ProjectEntry, providedToken: string): boolean {
  return verifyHashTimingSafe(project.tokenHash, providedToken);
}

export function verifyGlobalApiKey(config: McpxConfig, providedToken: string): boolean {
  const hash = config.auth.apiKeyHash;
  if (!hash) return false;
  return verifyHashTimingSafe(hash, providedToken);
}

export function createProjectEntry(params: {
  slug: string;
  rootPath: string;
  runtime?: ProjectRuntime;
  wslDistro?: string | null;
  wslPath?: string | null;
  useSail?: boolean;
  profile: ProjectProfile;
  permissions: Permission[];
  ttlHours?: number;
}): { entry: ProjectEntry; rawToken: string } {
  const { rawToken, tokenHash, tokenPreview } = generateToken();
  const now = new Date();
  const expiresAt = params.ttlHours
    ? new Date(now.getTime() + params.ttlHours * 3600_000).toISOString()
    : null;

  const normalizedRoot = parseWslUncPath(params.rootPath)
    ? params.rootPath
    : path.resolve(params.rootPath);

  const defaultRuntime: ProjectRuntime = process.platform === "win32" ? "windows" : "linux";

  const entry: ProjectEntry = ProjectEntrySchema.parse({
    slug: params.slug,
    kind: "project",
    rootPath: normalizedRoot,
    runtime: params.runtime ?? defaultRuntime,
    wslDistro: params.wslDistro ?? null,
    wslPath: params.wslPath ?? null,
    useSail: params.useSail ?? false,
    profile: params.profile,
    permissions: Array.from(new Set(params.permissions)),
    gsc: null,
    linkedGsc: [],
    enabled: true,
    tokenHash,
    tokenPreview,
    createdAt: now.toISOString(),
    expiresAt,
  });

  return { entry, rawToken };
}

export function createGscEntry(params: {
  slug: string;
  siteUrl: string;
  keyFile: string;
  serviceEmail: string;
  permissions: Permission[];
  ttlHours?: number;
}): { entry: ProjectEntry; rawToken: string } {
  const { rawToken, tokenHash, tokenPreview } = generateToken();
  const now = new Date();
  const expiresAt = params.ttlHours
    ? new Date(now.getTime() + params.ttlHours * 3600_000).toISOString()
    : null;

  const entry: ProjectEntry = ProjectEntrySchema.parse({
    slug: params.slug,
    kind: "gsc",
    rootPath: SECRETS_DIR,
    runtime: process.platform === "win32" ? "windows" : "linux",
    wslDistro: null,
    wslPath: null,
    useSail: false,
    profile: "gsc",
    permissions: Array.from(new Set(params.permissions)),
    gsc: {
      siteUrl: params.siteUrl,
      keyFile: path.resolve(params.keyFile),
      serviceEmail: params.serviceEmail,
    },
    linkedGsc: [],
    enabled: true,
    tokenHash,
    tokenPreview,
    createdAt: now.toISOString(),
    expiresAt,
  });

  return { entry, rawToken };
}
