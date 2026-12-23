import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PACKAGE_ROOT = fs.realpathSync(path.resolve(__dirname, "..", ".."));

function resolveMcpxHome(): string {
  const override = process.env.MCPX_HOME?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".mcpx");
}

export const MCPX_HOME = resolveMcpxHome();
export const DATA_DIR = MCPX_HOME;
export const CONFIG_FILE = path.join(MCPX_HOME, "config.json");
export const REGISTRY_FILE = path.join(MCPX_HOME, "registry.json");
export const OAUTH_FILE = path.join(MCPX_HOME, "oauth.json");
export const SECRETS_DIR = path.join(MCPX_HOME, "secrets");
export const LOGS_DIR = path.join(MCPX_HOME, "logs");
export const AUDIT_LOG_FILE = path.join(LOGS_DIR, "audit.jsonl");
export const TRASH_DIR = path.join(MCPX_HOME, ".trash");

export interface WslLocation {
  distro: string;
  linuxPath: string;
  uncPath: string;
}

export interface ResolvedProjectRoot {
  rootPath: string;
  runtime: "windows" | "wsl" | "linux";
  wslDistro: string | null;
  wslPath: string | null;
}

export function isWslEnvironment(): boolean {
  if (process.platform !== "linux") return false;
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  try {
    const version = fs.readFileSync("/proc/version", "utf8");
    return /microsoft|wsl/i.test(version);
  } catch {
    return false;
  }
}

export function ensureRuntimeDirs(): void {
  fs.mkdirSync(MCPX_HOME, { recursive: true });
  fs.mkdirSync(SECRETS_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(TRASH_DIR, { recursive: true });

  if (process.platform !== "win32") {
    try {
      fs.chmodSync(MCPX_HOME, 0o700);
    } catch {
    }
    try {
      fs.chmodSync(SECRETS_DIR, 0o700);
    } catch {
    }
  }
}

export async function lockSecretFilePermissions(filePath: string): Promise<boolean> {
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600);
      return true;
    } catch {
      return false;
    }
  }

  try {
    const user = os.userInfo().username;
    const domain = process.env.USERDOMAIN;
    const candidates = domain ? [`${domain}\\${user}:(F)`, `${user}:(F)`] : [`${user}:(F)`];
    for (const principal of candidates) {
      const res = await execa(
        "icacls",
        [filePath, "/inheritance:r", "/grant:r", principal, "*S-1-5-18:(F)", "*S-1-5-32-544:(F)"],
        { reject: false, stdin: "ignore", timeout: 8000, windowsHide: true }
      );
      if (res.exitCode === 0) return true;
    }
  } catch {
  }
  return false;
}

export function parseWslUncPath(input: string): WslLocation | null {
  const match = input.trim().match(/^\\\\(?:wsl\.localhost|wsl\$)\\([^\\/]+)(?:[\\/](.*))?$/i);
  if (!match) return null;
  const distro = match[1];
  const rawRest = (match[2] ?? "").replace(/\//g, "\\").replace(/^\\+|\\+$/g, "");
  const linuxPath = rawRest ? "/" + rawRest.replace(/\\/g, "/") : "/";
  const uncPath = rawRest
    ? `\\\\wsl.localhost\\${distro}\\${rawRest}`
    : `\\\\wsl.localhost\\${distro}`;
  return { distro, linuxPath, uncPath };
}

export function wslShorthandToUnc(spec: string): WslLocation {
  const idx = spec.indexOf(":");
  if (idx <= 0) {
    throw new Error("Invalid --wsl format. Use <distro>:/absolute/linux/path (e.g. Ubuntu:/home/user/app).");
  }
  const distro = spec.slice(0, idx).trim();
  const linuxRaw = spec.slice(idx + 1).trim();
  if (!distro || !linuxRaw.startsWith("/")) {
    throw new Error("Invalid --wsl format. Linux path must start with '/'.");
  }
  const cleanedLinux = linuxRaw.replace(/\/+$/g, "") || "/";
  const winRest = cleanedLinux.slice(1).replace(/\//g, "\\");
  const uncPath = winRest
    ? `\\\\wsl.localhost\\${distro}\\${winRest}`
    : `\\\\wsl.localhost\\${distro}`;
  return { distro, linuxPath: cleanedLinux, uncPath };
}

export function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isSameOrInside(target: string, parent: string): boolean {
  const tWsl = parseWslUncPath(target);
  const pWsl = parseWslUncPath(parent);
  if (tWsl || pWsl) {
    if (!tWsl || !pWsl) return false;
    if (tWsl.distro.toLowerCase() !== pWsl.distro.toLowerCase()) return false;
    if (tWsl.linuxPath === pWsl.linuxPath) return true;
    const prefix = pWsl.linuxPath.endsWith("/") ? pWsl.linuxPath : pWsl.linuxPath + "/";
    return tWsl.linuxPath.startsWith(prefix);
  }
  const normTarget = normalizeForCompare(target);
  const normParent = normalizeForCompare(parent);
  if (normTarget === normParent) return true;
  const prefix = normParent.endsWith(path.sep) ? normParent : normParent + path.sep;
  return normTarget.startsWith(prefix);
}

function assertNotBlockedOverlap(targetPath: string): void {
  const protectedDirs = [MCPX_HOME, PACKAGE_ROOT];
  for (const dir of protectedDirs) {
    if (isSameOrInside(targetPath, dir) || isSameOrInside(dir, targetPath)) {
      throw new Error(
        `Blocked: project path cannot overlap with or contain mcpx directory (${dir}).`
      );
    }
  }
}

export function assertSafeProjectRoot(inputDir: string): ResolvedProjectRoot {
  const candidate = parseWslUncPath(inputDir) ? inputDir : path.resolve(inputDir);
  const wslInput = parseWslUncPath(candidate);

  if (wslInput) {
    if (wslInput.linuxPath === "/") {
      throw new Error("Registering the WSL root directory (/) is blocked for security.");
    }
    if (!fs.existsSync(wslInput.uncPath)) {
      throw new Error(`WSL path does not exist: ${wslInput.uncPath}`);
    }
    const realTarget = fs.realpathSync(wslInput.uncPath);
    if (!fs.statSync(realTarget).isDirectory()) {
      throw new Error(`WSL path is not a directory: ${realTarget}`);
    }
    const realWsl = parseWslUncPath(realTarget);
    if (!realWsl || realWsl.linuxPath === "/") {
      throw new Error("Resolved WSL path is invalid or points to root.");
    }
    const mntMatch = realWsl.linuxPath.match(/^\/mnt\/([a-z])(?:\/(.*))?$/);
    if (mntMatch) {
      const drive = mntMatch[1].toUpperCase();
      const rest = (mntMatch[2] ?? "").replace(/\//g, "\\");
      const winEquiv = rest ? `${drive}:\\${rest}` : `${drive}:\\`;
      assertNotBlockedOverlap(winEquiv);
    }
    return {
      rootPath: realWsl.uncPath,
      runtime: "wsl",
      wslDistro: realWsl.distro,
      wslPath: realWsl.linuxPath,
    };
  }

  const resolved = path.resolve(inputDir);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${resolved}`);
  }
  const realTarget = fs.realpathSync(resolved);
  if (!fs.statSync(realTarget).isDirectory()) {
    throw new Error(`Path is not a directory: ${realTarget}`);
  }
  if (path.parse(realTarget).root === realTarget) {
    throw new Error("Registering a filesystem/drive root is blocked for security.");
  }
  assertNotBlockedOverlap(realTarget);

  return {
    rootPath: realTarget,
    runtime: process.platform === "win32" ? "windows" : "linux",
    wslDistro: null,
    wslPath: null,
  };
}
