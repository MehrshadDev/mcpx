import fs from "node:fs";
import { AUDIT_LOG_FILE, ensureRuntimeDirs } from "./paths.js";

export function logAudit(
  project: string,
  tool: string,
  status: "ok" | "error" | "denied",
  meta: Record<string, unknown> = {}
): void {
  ensureRuntimeDirs();
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    project,
    tool,
    status,
    ...meta,
  });
  fs.appendFile(AUDIT_LOG_FILE, line + "\n", () => {});
}

export function readRecentAuditLogs(limit = 30, projectSlug?: string): string[] {
  if (!fs.existsSync(AUDIT_LOG_FILE)) return [];
  const lines = fs
    .readFileSync(AUDIT_LOG_FILE, "utf8")
    .split(/\r?\n/)
    .filter(Boolean);

  const filtered = projectSlug
    ? lines.filter((line) => {
        try {
          return JSON.parse(line).project === projectSlug;
        } catch {
          return false;
        }
      })
    : lines;

  return filtered.slice(-limit);
}