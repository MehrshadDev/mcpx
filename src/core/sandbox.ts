import fs from "node:fs";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import { isSameOrInside } from "./paths.js";
import { PROFILES } from "./profiles.js";
import type { ProjectEntry } from "./registry.js";

const ALLOWED_ENV_FILES = new Set([
  ".env.example",
  ".env.dist",
  ".env.sample",
  ".env.testing.example",
]);

const SENSITIVE_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".pfx",
  ".p12",
  ".jks",
  ".sqlite",
  ".sqlite3",
]);

export function toPosixRel(rel: string): string {
  return rel.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
}

export class ProjectSandbox {
  public readonly root: string;
  public readonly project: ProjectEntry;
  private readonly ig: Ignore;
  private readonly sensitiveExact: Set<string>;

  constructor(project: ProjectEntry) {
    this.project = project;
    this.root = fs.realpathSync(project.rootPath);
    const profileDef = PROFILES[project.profile];
    this.sensitiveExact = new Set(profileDef.sensitiveExact.map((s) => s.toLowerCase()));

    this.ig = ignore();
    this.ig.add(profileDef.defaultIgnores);

    const gitignorePath = path.join(this.root, ".gitignore");
    if (fs.existsSync(gitignorePath)) {
      try {
        this.ig.add(fs.readFileSync(gitignorePath, "utf8"));
      } catch {
      }
    }
  }

  public isSensitive(relPath: string): boolean {
    const posix = toPosixRel(relPath).toLowerCase();
    if (!posix) return false;
    const parts = posix.split("/");
    const base = parts[parts.length - 1];

    if (parts[0] === ".git") return true;
    if (this.sensitiveExact.has(posix)) return true;

    if ((base === ".env" || base.startsWith(".env.")) && !ALLOWED_ENV_FILES.has(base)) {
      return true;
    }

    if (base.startsWith("id_rsa") || base.startsWith("id_ed25519")) return true;
    if (SENSITIVE_EXTENSIONS.has(path.extname(base))) return true;

    return false;
  }

  public isIgnored(relPath: string): boolean {
    const posix = toPosixRel(relPath);
    if (!posix || posix === ".") return false;
    if (this.isSensitive(posix)) return true;
    return this.ig.ignores(posix);
  }

  public resolvePath(
    inputPath: string,
    options: { mustExist?: boolean } = {}
  ): { absPath: string; relPath: string } {
    if (inputPath.includes("\0")) {
      throw new Error("Invalid path: null byte detected.");
    }

    const cleaned = inputPath.trim();
    if (cleaned === "" || cleaned === ".") {
      return { absPath: this.root, relPath: "." };
    }

    if (
      path.isAbsolute(cleaned) ||
      /^[a-zA-Z]:/.test(cleaned) ||
      cleaned.startsWith("\\\\")
    ) {
      throw new Error("Only project-relative paths are allowed.");
    }

    const candidate = path.resolve(this.root, cleaned);
    if (!isSameOrInside(candidate, this.root)) {
      throw new Error("Access denied: path escapes project root.");
    }

    const relPath = toPosixRel(path.relative(this.root, candidate));
    if (this.isSensitive(relPath)) {
      throw new Error(`Access denied: sensitive file blocked (${relPath}).`);
    }

    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }

    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!isSameOrInside(realProbe, this.root)) {
        throw new Error("Access denied: symlink target escapes project root.");
      }
    }

    if (options.mustExist && !fs.existsSync(candidate)) {
      throw new Error(`Path not found: ${relPath}`);
    }

    return { absPath: candidate, relPath };
  }

  public getGlobIgnorePatterns(): string[] {
    return [...PROFILES[this.project.profile].defaultIgnores, "**/.git/**"];
  }
}