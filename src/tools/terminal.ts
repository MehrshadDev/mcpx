import fs from "node:fs";
import path from "node:path";
import { execa } from "execa";
import { MCPX_HOME } from "../core/paths.js";
import { PROFILES, type AllowedProgram } from "../core/profiles.js";
import type { ProjectEntry } from "../core/registry.js";

const MAX_OUTPUT_CHARS = 24_000;
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = 120_000;

const ALLOWED_GIT_SUB = new Set([
  "status",
  "diff",
  "log",
  "branch",
  "show",
  "add",
  "commit",
  "restore",
  "rev-parse",
]);

const ALLOWED_ARTISAN_SUB = new Set([
  "list",
  "about",
  "route:list",
  "test",
  "config:clear",
  "cache:clear",
  "view:clear",
  "optimize:clear",
  "migrate:status",
  "make:controller",
  "make:model",
  "make:migration",
  "make:request",
  "make:livewire",
  "make:test",
  "make:policy",
  "make:job",
  "make:mail",
  "make:notification",
  "make:event",
  "make:listener",
  "make:middleware",
  "make:resource",
  "make:seeder",
  "make:factory",
]);

const ALLOWED_NPM_SCRIPTS = new Set([
  "build",
  "lint",
  "test",
  "typecheck",
  "check",
  "format",
]);

const ALLOWED_COMPOSER_SUB = new Set([
  "validate",
  "show",
  "dump-autoload",
  "test",
]);

function getSafeEnv(isWsl: boolean): Record<string, string> {
  const keys = [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "HOME",
    "COMSPEC",
  ];
  const env: Record<string, string> = { NO_COLOR: "1", FORCE_COLOR: "0" };
  for (const k of keys) {
    const val = process.env[k];
    if (val) env[k] = val;
  }
  if (isWsl) {
    env.WSLENV = "NO_COLOR:FORCE_COLOR";
  }
  return env;
}

function validateArgs(args: string[]): void {
  for (const arg of args) {
    if (arg.includes("\0")) throw new Error("Null byte in argument.");
    if (arg.includes("..")) throw new Error(`Blocked parent traversal in arg: ${arg}`);
    if (/^[a-zA-Z]:/.test(arg) || arg.startsWith("\\\\") || arg.startsWith("/")) {
      throw new Error(`Absolute paths in args are blocked: ${arg}`);
    }
    if (/\.env(\.|$)/i.test(arg) && !/\.env\.example/i.test(arg)) {
      throw new Error("Referencing .env in terminal arguments is blocked.");
    }
  }
}

function wrapWsl(
  project: ProjectEntry,
  linuxBin: string,
  linuxArgs: string[]
): { bin: string; fullArgs: string[] } {
  if (process.platform !== "win32") {
    throw new Error(
      `Project "${project.slug}" is registered with Windows-to-WSL bridge mode, which requires running mcpx on Windows.`
    );
  }
  if (!project.wslDistro || !project.wslPath) {
    throw new Error(`WSL configuration missing for project "${project.slug}".`);
  }
  return {
    bin: "wsl.exe",
    fullArgs: ["-d", project.wslDistro, "--cd", project.wslPath, "--exec", linuxBin, ...linuxArgs],
  };
}

function resolveCommand(
  project: ProjectEntry,
  program: AllowedProgram,
  args: string[]
): { bin: string; fullArgs: string[] } {
  const isWsl = project.runtime === "wsl";
  const isWslSail = isWsl && project.useSail;

  const allowedForProfile = PROFILES[project.profile].allowedPrograms;
  const programAllowed =
    program === "sail" ? isWslSail : allowedForProfile.includes(program);

  if (!programAllowed) {
    const available = isWslSail ? [...allowedForProfile, "sail"] : allowedForProfile;
    throw new Error(
      `Program "${program}" is not enabled for "${project.slug}" (${project.profile}). Allowed: ${available.join(", ")}`
    );
  }

  validateArgs(args);

  if (program === "sail") {
    const sub = args[0];
    const valid =
      (sub === "ps" && args.length === 1) ||
      (sub === "stop" && args.length === 1) ||
      (sub === "restart" && args.length <= 2) ||
      (sub === "up" && args.length === 2 && args[1] === "-d");
    if (!valid) {
      throw new Error("Only 'sail ps', 'sail up -d', 'sail stop', and 'sail restart [service]' are allowed.");
    }
    return wrapWsl(project, "./vendor/bin/sail", args);
  }

  if (program === "git") {
    const sub = args[0];
    if (!sub || !ALLOWED_GIT_SUB.has(sub)) {
      throw new Error(`git subcommand not allowed: ${sub ?? "(empty)"}`);
    }
    if (args.some((a) => a === "-c" || a.startsWith("--exec") || a.startsWith("--upload-pack"))) {
      throw new Error("Dangerous git flag blocked.");
    }
    return isWsl ? wrapWsl(project, "git", args) : { bin: "git", fullArgs: args };
  }

  if (program === "php") {
    const isLint = args[0] === "-l" && args.length === 2;
    const isTestRunner = args[0] === "vendor/bin/phpunit" || args[0] === "vendor/bin/pest";
    const isArtisan = args[0] === "artisan";

    if (isArtisan) {
      const sub = args[1];
      if (!sub || !ALLOWED_ARTISAN_SUB.has(sub)) {
        throw new Error(`artisan command not allowed: ${sub ?? "(empty)"}`);
      }
      if (isWslSail) return wrapWsl(project, "./vendor/bin/sail", args);
      return isWsl ? wrapWsl(project, "php", args) : { bin: "php", fullArgs: args };
    }

    if (isLint || isTestRunner) {
      if (isWslSail) return wrapWsl(project, "./vendor/bin/sail", ["php", ...args]);
      return isWsl ? wrapWsl(project, "php", args) : { bin: "php", fullArgs: args };
    }

    throw new Error(
      "Only 'php -l <file>', 'php artisan <allowlisted>', and 'php vendor/bin/phpunit|pest' are allowed."
    );
  }

  if (program === "npm") {
    const sub = args[0];
    if (sub === "run") {
      const script = args[1];
      if (!script || !ALLOWED_NPM_SCRIPTS.has(script)) {
        throw new Error(`npm script not allowed: ${script ?? "(empty)"}`);
      }
    } else if (sub !== "test" && sub !== "ls" && sub !== "outdated") {
      throw new Error(`npm subcommand not allowed: ${sub ?? "(empty)"}`);
    }

    if (isWslSail) return wrapWsl(project, "./vendor/bin/sail", ["npm", ...args]);
    if (isWsl) return wrapWsl(project, "npm", args);

    const npmCli =
      process.env.MCPX_NPM_CLI_JS ??
      path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    if (fs.existsSync(npmCli)) {
      return { bin: process.execPath, fullArgs: [npmCli, ...args] };
    }
    if (process.platform !== "win32") {
      return { bin: "npm", fullArgs: args };
    }
    throw new Error(`npm-cli.js not found (${npmCli}). Set MCPX_NPM_CLI_JS if needed.`);
  }

  if (program === "composer") {
    const sub = args[0];
    if (!sub || !ALLOWED_COMPOSER_SUB.has(sub)) {
      throw new Error(`composer subcommand not allowed: ${sub ?? "(empty)"}`);
    }

    if (isWslSail) return wrapWsl(project, "./vendor/bin/sail", ["composer", ...args]);
    if (isWsl) return wrapWsl(project, "composer", args);

    if (process.platform === "win32") {
      const composerPhar =
        process.env.MCPX_COMPOSER_PHAR ?? "C:\\ProgramData\\ComposerSetup\\bin\\composer.phar";
      if (!fs.existsSync(composerPhar)) {
        throw new Error(`composer.phar not found (${composerPhar}). Set MCPX_COMPOSER_PHAR if needed.`);
      }
      return { bin: "php", fullArgs: [composerPhar, ...args] };
    }
    return { bin: "composer", fullArgs: args };
  }

  if (program === "pytest") {
    return isWsl ? wrapWsl(project, "pytest", args) : { bin: "pytest", fullArgs: args };
  }

  if (args[0] === "-m" && (args[1] === "pytest" || args[1] === "unittest" || args[1] === "py_compile")) {
    const pyBin = isWsl || process.platform !== "win32" ? "python3" : "python";
    return isWsl ? wrapWsl(project, "python3", args) : { bin: pyBin, fullArgs: args };
  }
  throw new Error("Only 'python -m pytest|unittest|py_compile' is allowed.");
}

export async function runProjectCommand(
  project: ProjectEntry,
  program: AllowedProgram,
  args: string[],
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<{ exitCode: number | null; output: string; truncated: boolean; timedOut: boolean }> {
  const { bin, fullArgs } = resolveCommand(project, program, args);
  const clampedTimeout = Math.min(Math.max(timeoutMs, 1000), MAX_TIMEOUT_MS);
  const isWsl = project.runtime === "wsl";

  const result = await execa(bin, fullArgs, {
    cwd: isWsl ? MCPX_HOME : project.rootPath,
    env: getSafeEnv(isWsl),
    extendEnv: false,
    stdin: "ignore",
    shell: false,
    reject: false,
    all: true,
    timeout: clampedTimeout,
    windowsHide: true,
  });

  const combined =
    typeof result.all === "string"
      ? result.all
      : [result.stdout, result.stderr].filter((s) => typeof s === "string" && s.length > 0).join("\n");

  const truncated = combined.length > MAX_OUTPUT_CHARS;
  const output = truncated ? combined.slice(0, MAX_OUTPUT_CHARS) : combined;

  return {
    exitCode: result.exitCode ?? null,
    output,
    truncated,
    timedOut: Boolean(result.timedOut),
  };
}