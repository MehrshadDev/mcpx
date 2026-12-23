import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createTwoFilesPatch } from "diff";
import fg from "fast-glob";
import { z } from "zod";
import { logAudit } from "../core/audit.js";
import { TRASH_DIR } from "../core/paths.js";
import { PROFILES } from "../core/profiles.js";
import type { ProjectEntry } from "../core/registry.js";
import { ProjectSandbox, toPosixRel } from "../core/sandbox.js";
import { runProjectCommand } from "./terminal.js";

const MAX_READ_FILE_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;

function okText(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errText(message: string) {
  return { content: [{ type: "text" as const, text: `ERROR: ${message}` }], isError: true };
}

function applySurgicalEdit(
  raw: string,
  oldText: string,
  newText: string,
  replaceAll: boolean
): { updated: string; count: number } {
  const usesCrlf = raw.includes("\r\n");
  const norm = raw.replace(/\r\n/g, "\n");
  const target = oldText.replace(/\r\n/g, "\n");
  const replacement = newText.replace(/\r\n/g, "\n");

  const occurrences = norm.split(target).length - 1;
  if (occurrences === 0) {
    throw new Error("old_text not found. Read exact lines with read_file first.");
  }
  if (occurrences > 1 && !replaceAll) {
    throw new Error(
      `old_text matched ${occurrences} times. Provide more surrounding context or set replace_all: true.`
    );
  }

  const nextNorm = replaceAll
    ? norm.split(target).join(replacement)
    : norm.replace(target, replacement);

  return {
    updated: usesCrlf ? nextNorm.replace(/\n/g, "\r\n") : nextNorm,
    count: replaceAll ? occurrences : 1,
  };
}

export function createProjectMcpServer(project: ProjectEntry): McpServer {
  const sandbox = new ProjectSandbox(project);
  const perms = new Set(project.permissions);
  const profileDef = PROFILES[project.profile];
  const isWslSail = project.runtime === "wsl" && project.useSail;
  const availablePrograms = isWslSail
    ? [...profileDef.allowedPrograms, "sail"]
    : profileDef.allowedPrograms;

  const server = new McpServer({
    name: `mcpx-${project.slug}`,
    version: "1.0.0",
  });

  if (perms.has("read")) {
    server.registerTool(
      "project_info",
      {
        description:
          "Get metadata, runtime, Sail mode, profile, permissions, allowed commands, and top-level layout for this project.",
        inputSchema: {},
      },
      async () => {
        try {
          const top = fs
            .readdirSync(sandbox.root, { withFileTypes: true })
            .filter((e) => !sandbox.isIgnored(e.name))
            .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
            .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));

          const runtimeLabel =
            project.runtime === "wsl"
              ? `WSL (${project.wslDistro}:${project.wslPath})${project.useSail ? " + Laravel Sail (Docker)" : ""}`
              : "Windows";

          const info = [
            `Project: ${project.slug}`,
            `Runtime: ${runtimeLabel}`,
            `Profile: ${project.profile} (${profileDef.label})`,
            `Permissions: ${project.permissions.join(", ")}`,
            `Allowed terminal programs: ${perms.has("exec") ? availablePrograms.join(", ") : "(disabled)"}`,
            `\nTop-level entries:\n${top.map((t) => `  - ${t}`).join("\n")}`,
          ].join("\n");

          logAudit(project.slug, "project_info", "ok");
          return okText(info);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "project_info", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "list_files",
      {
        description:
          "List files inside the project using glob patterns (respects .gitignore and blocks sensitive files).",
        inputSchema: {
          subpath: z.string().default(".").describe("Relative directory to list inside"),
          pattern: z.string().default("**/*").describe("Glob pattern (e.g. 'app/**/*.php', 'resources/js/**/*.tsx')"),
          max_results: z.number().int().min(1).max(500).default(200),
        },
      },
      async ({ subpath, pattern, max_results }) => {
        try {
          const { absPath, relPath } = sandbox.resolvePath(subpath, { mustExist: true });
          if (!fs.statSync(absPath).isDirectory()) return errText("subpath is not a directory.");

          const matches = await fg(pattern, {
            cwd: absPath,
            onlyFiles: true,
            dot: false,
            followSymbolicLinks: false,
            ignore: sandbox.getGlobIgnorePatterns(),
          });

          const filtered: string[] = [];
          for (const m of matches.sort()) {
            const fullRel = relPath === "." ? toPosixRel(m) : `${relPath}/${toPosixRel(m)}`;
            if (sandbox.isIgnored(fullRel)) continue;
            filtered.push(fullRel);
            if (filtered.length >= max_results) break;
          }

          logAudit(project.slug, "list_files", "ok", { subpath: relPath, pattern, count: filtered.length });
          const suffix = matches.length > filtered.length ? `\n... (showing first ${filtered.length} files)` : "";
          return okText(filtered.length ? filtered.join("\n") + suffix : "(no matching files)");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "list_files", "denied", { subpath, pattern, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "read_file",
      {
        description: "Read a text file with line numbers and optional start_line / end_line pagination.",
        inputSchema: {
          path: z.string().describe("Relative file path"),
          start_line: z.number().int().min(1).default(1),
          end_line: z.number().int().min(1).optional(),
        },
      },
      async ({ path: inputPath, start_line, end_line }) => {
        try {
          const { absPath, relPath } = sandbox.resolvePath(inputPath, { mustExist: true });
          const stat = fs.statSync(absPath);
          if (!stat.isFile()) return errText("Target is not a file.");
          if (stat.size > MAX_READ_FILE_BYTES) return errText(`File too large (${stat.size} bytes).`);

          const raw = fs.readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
          const lines = raw.split("\n");
          const startIdx = Math.max(start_line - 1, 0);
          const endIdx = Math.min(end_line ?? startIdx + 300, lines.length);
          const numbered = lines.slice(startIdx, endIdx).map((l, i) => `${startIdx + i + 1}: ${l}`);

          logAudit(project.slug, "read_file", "ok", { path: relPath, range: `${startIdx + 1}-${endIdx}` });
          return okText(`File: ${relPath} (lines ${startIdx + 1}-${endIdx} of ${lines.length})\n\n${numbered.join("\n")}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "read_file", "denied", { path: inputPath, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "read_files_batch",
      {
        description: "Read up to 8 files in a single tool call (max 250 lines per file) to reduce round-trips.",
        inputSchema: {
          paths: z.array(z.string()).min(1).max(8),
          max_lines_per_file: z.number().int().min(10).max(250).default(150),
        },
      },
      async ({ paths, max_lines_per_file }) => {
        const blocks: string[] = [];
        for (const p of paths) {
          try {
            const { absPath, relPath } = sandbox.resolvePath(p, { mustExist: true });
            const stat = fs.statSync(absPath);
            if (!stat.isFile() || stat.size > MAX_READ_FILE_BYTES) {
              blocks.push(`=== ${p} ===\nERROR: Not a readable text file or too large.`);
              continue;
            }
            const lines = fs.readFileSync(absPath, "utf8").replace(/\r\n/g, "\n").split("\n");
            const slice = lines.slice(0, max_lines_per_file).map((l, i) => `${i + 1}: ${l}`);
            const trunc = lines.length > max_lines_per_file ? `\n... (${lines.length - max_lines_per_file} more lines)` : "";
            blocks.push(`=== ${relPath} (${lines.length} lines) ===\n${slice.join("\n")}${trunc}`);
          } catch (e) {
            blocks.push(`=== ${p} ===\nERROR: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        logAudit(project.slug, "read_files_batch", "ok", { count: paths.length });
        return okText(blocks.join("\n\n"));
      }
    );

    server.registerTool(
      "search_code",
      {
        description: "Search for a literal string or regex across project files with optional glob filter.",
        inputSchema: {
          query: z.string().min(2).max(200),
          glob: z.string().default("**/*").describe("Optional file glob (e.g. 'app/**/*.php' or 'resources/**/*.{tsx,ts}')"),
          is_regex: z.boolean().default(false),
          case_sensitive: z.boolean().default(false),
          max_matches: z.number().int().min(1).max(100).default(50),
        },
      },
      async ({ query, glob, is_regex, case_sensitive, max_matches }) => {
        try {
          const matcher = is_regex ? new RegExp(query, case_sensitive ? "" : "i") : null;
          const needle = case_sensitive ? query : query.toLowerCase();

          const files = await fg(glob, {
            cwd: sandbox.root,
            onlyFiles: true,
            dot: false,
            followSymbolicLinks: false,
            ignore: sandbox.getGlobIgnorePatterns(),
          });

          const hits: string[] = [];
          for (const rel of files) {
            if (hits.length >= max_matches) break;
            const posixRel = toPosixRel(rel);
            if (sandbox.isIgnored(posixRel)) continue;

            const abs = path.join(sandbox.root, rel);
            let stat: fs.Stats;
            try {
              stat = fs.statSync(abs);
            } catch {
              continue;
            }
            if (!stat.isFile() || stat.size > 1024 * 1024) continue;

            const buf = fs.readFileSync(abs);
            if (buf.subarray(0, 512).includes(0)) continue;

            const lines = buf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              const matched = matcher
                ? matcher.test(line)
                : (case_sensitive ? line : line.toLowerCase()).includes(needle);
              if (matched) {
                hits.push(`${posixRel}:${i + 1}: ${line.trim().slice(0, 220)}`);
                if (hits.length >= max_matches) break;
              }
            }
          }

          logAudit(project.slug, "search_code", "ok", { query, glob, hits: hits.length });
          return okText(
            hits.length
              ? hits.join("\n") + (hits.length >= max_matches ? `\n... (reached max ${max_matches} matches)` : "")
              : "No matches found."
          );
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "search_code", "error", { query, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "git_status_and_diff",
      {
        description: "Inspect git status and optional working-tree diff (read-only) to review changes.",
        inputSchema: {
          include_diff: z.boolean().default(false),
          path: z.string().optional().describe("Optional relative file path for git diff"),
        },
      },
      async ({ include_diff, path: filePath }) => {
        try {
          const statusRes = await runProjectCommand(project, "git", ["status", "--short", "--branch"]);
          let out = `=== git status ===\n${statusRes.output || "(clean)"}`;

          if (include_diff) {
            const diffArgs = ["diff"];
            if (filePath) {
              const { relPath } = sandbox.resolvePath(filePath);
              diffArgs.push("--", relPath);
            }
            const diffRes = await runProjectCommand(project, "git", diffArgs);
            out += `\n\n=== git diff ===\n${diffRes.output || "(no unstaged diff)"}`;
          }

          logAudit(project.slug, "git_status_and_diff", "ok", { include_diff, filePath });
          return okText(out);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "git_status_and_diff", "error", { error: msg });
          return errText(msg);
        }
      }
    );
  }

  if (perms.has("write")) {
    server.registerTool(
      "write_file",
      {
        description:
          "Create a new file (creates parent directories automatically). Set overwrite: true to replace an existing file.",
        inputSchema: {
          path: z.string().describe("Relative file path"),
          content: z.string(),
          overwrite: z.boolean().default(false),
        },
      },
      async ({ path: inputPath, content, overwrite }) => {
        try {
          const bytes = Buffer.byteLength(content, "utf8");
          if (bytes > MAX_WRITE_BYTES) return errText("Content exceeds 512 KB limit.");

          const { absPath, relPath } = sandbox.resolvePath(inputPath);
          const existed = fs.existsSync(absPath);
          if (existed && !overwrite) {
            return errText("File already exists. Use edit_file/multi_edit or pass overwrite: true.");
          }

          const prev = existed ? fs.readFileSync(absPath, "utf8") : "";
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, content, "utf8");

          logAudit(project.slug, "write_file", "ok", { path: relPath, bytes, overwrite });
          if (existed) {
            const patch = createTwoFilesPatch(relPath, relPath, prev, content, "before", "after", { context: 2 });
            return okText(`Overwrote ${relPath} (${bytes} bytes).\n\n${patch.slice(0, 6000)}`);
          }
          return okText(`Created ${relPath} (${bytes} bytes).`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "write_file", "denied", { path: inputPath, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "edit_file",
      {
        description:
          "Surgical search-and-replace inside an existing file (preserves CRLF/LF and returns a unified diff).",
        inputSchema: {
          path: z.string().describe("Relative file path"),
          old_text: z.string().min(1),
          new_text: z.string(),
          replace_all: z.boolean().default(false),
        },
      },
      async ({ path: inputPath, old_text, new_text, replace_all }) => {
        try {
          const { absPath, relPath } = sandbox.resolvePath(inputPath, { mustExist: true });
          const raw = fs.readFileSync(absPath, "utf8");
          const { updated, count } = applySurgicalEdit(raw, old_text, new_text, replace_all);

          fs.writeFileSync(absPath, updated, "utf8");
          const patch = createTwoFilesPatch(relPath, relPath, raw, updated, "before", "after", { context: 3 });

          logAudit(project.slug, "edit_file", "ok", { path: relPath, replacements: count });
          return okText(`Updated ${relPath} (${count} replacement(s)).\n\n${patch.slice(0, 8000)}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "edit_file", "denied", { path: inputPath, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "multi_edit",
      {
        description:
          "Apply multiple surgical search-and-replace edits to a single file atomically (if any edit fails, no change is written).",
        inputSchema: {
          path: z.string().describe("Relative file path"),
          edits: z
            .array(
              z.object({
                old_text: z.string().min(1),
                new_text: z.string(),
                replace_all: z.boolean().default(false),
              })
            )
            .min(1)
            .max(20),
        },
      },
      async ({ path: inputPath, edits }) => {
        try {
          const { absPath, relPath } = sandbox.resolvePath(inputPath, { mustExist: true });
          const original = fs.readFileSync(absPath, "utf8");
          let working = original;
          let totalCount = 0;

          for (let i = 0; i < edits.length; i++) {
            const ed = edits[i];
            try {
              const res = applySurgicalEdit(working, ed.old_text, ed.new_text, ed.replace_all);
              working = res.updated;
              totalCount += res.count;
            } catch (err) {
              throw new Error(`Edit #${i + 1} failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          }

          fs.writeFileSync(absPath, working, "utf8");
          const patch = createTwoFilesPatch(relPath, relPath, original, working, "before", "after", { context: 2 });

          logAudit(project.slug, "multi_edit", "ok", { path: relPath, edits: edits.length, replacements: totalCount });
          return okText(`Applied ${edits.length} edits (${totalCount} replacement(s)) to ${relPath}.\n\n${patch.slice(0, 8000)}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "multi_edit", "denied", { path: inputPath, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "move_file",
      {
        description: "Move or rename a file inside the project sandbox.",
        inputSchema: {
          from: z.string(),
          to: z.string(),
          overwrite: z.boolean().default(false),
        },
      },
      async ({ from, to, overwrite }) => {
        try {
          const src = sandbox.resolvePath(from, { mustExist: true });
          const dst = sandbox.resolvePath(to);
          if (!fs.statSync(src.absPath).isFile()) return errText("Source must be a file.");
          if (fs.existsSync(dst.absPath) && !overwrite) {
            return errText(`Destination exists: ${dst.relPath}. Set overwrite: true to replace.`);
          }
          fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
          fs.renameSync(src.absPath, dst.absPath);

          logAudit(project.slug, "move_file", "ok", { from: src.relPath, to: dst.relPath });
          return okText(`Moved ${src.relPath} -> ${dst.relPath}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "move_file", "denied", { from, to, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "delete_file",
      {
        description: "Safely move a project file into mcpx's external .trash folder instead of permanently deleting it.",
        inputSchema: {
          path: z.string().describe("Relative file path"),
        },
      },
      async ({ path: inputPath }) => {
        try {
          const { absPath, relPath } = sandbox.resolvePath(inputPath, { mustExist: true });
          if (!fs.statSync(absPath).isFile()) return errText("Only single files can be deleted.");
          const backupName = `${project.slug}_${Date.now()}_${relPath.replace(/[\\/]/g, "__")}`;
          fs.mkdirSync(TRASH_DIR, { recursive: true });
          const dest = path.join(TRASH_DIR, backupName);
          fs.copyFileSync(absPath, dest);
          fs.unlinkSync(absPath);

          logAudit(project.slug, "delete_file", "ok", { path: relPath, backup: backupName });
          return okText(`Moved ${relPath} to .trash (${backupName}).`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "delete_file", "denied", { path: inputPath, error: msg });
          return errText(msg);
        }
      }
    );
  }

  if (perms.has("exec")) {
    server.registerTool(
      "run_command",
      {
        description:
          "Run an allowlisted project command (git, php, npm, composer, python, pytest, sail) with shell disabled. For Laravel Sail projects in WSL, php/composer/npm automatically run inside Docker via Sail.",
        inputSchema: {
          program: z.enum(["git", "php", "npm", "composer", "python", "pytest", "sail"]),
          args: z.array(z.string()).max(25),
          timeout_ms: z.number().int().min(1000).max(120000).default(45000),
        },
      },
      async ({ program, args, timeout_ms }) => {
        try {
          const res = await runProjectCommand(project, program, args, timeout_ms);
          logAudit(project.slug, "run_command", "ok", {
            program,
            args,
            exitCode: res.exitCode,
            timedOut: res.timedOut,
          });
          const header = `Exit: ${res.exitCode}${res.timedOut ? " (TIMED OUT)" : ""}${res.truncated ? " (TRUNCATED)" : ""}`;
          return okText(`${header}\n\n${res.output || "(no output)"}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "run_command", "denied", { program, args, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "run_tests",
      {
        description:
          "Run the project's test suite automatically based on profile (Laravel artisan test via Sail when enabled, npm test, or pytest) with optional filter.",
        inputSchema: {
          filter: z.string().max(120).optional().describe("Optional test file path or test name filter"),
          timeout_ms: z.number().int().min(5000).max(120000).default(60000),
        },
      },
      async ({ filter, timeout_ms }) => {
        try {
          let program: "php" | "npm" | "pytest";
          let args: string[];

          if (project.profile === "laravel-react" || project.profile === "laravel") {
            program = "php";
            args = filter ? ["artisan", "test", `--filter=${filter}`] : ["artisan", "test"];
          } else if (project.profile === "python") {
            program = "pytest";
            args = filter ? ["-k", filter] : [];
          } else {
            program = "npm";
            args = filter ? ["test", "--", filter] : ["test"];
          }

          const res = await runProjectCommand(project, program, args, timeout_ms);
          logAudit(project.slug, "run_tests", "ok", { program, args, exitCode: res.exitCode });
          const header = `Command: ${program} ${args.join(" ")}\nExit: ${res.exitCode}${res.timedOut ? " (TIMED OUT)" : ""}${res.truncated ? " (TRUNCATED)" : ""}`;
          return okText(`${header}\n\n${res.output || "(no output)"}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logAudit(project.slug, "run_tests", "error", { filter, error: msg });
          return errText(msg);
        }
      }
    );
  }

  return server;
}