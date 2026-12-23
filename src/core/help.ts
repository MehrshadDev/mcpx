import { isAuthRequired, loadConfig } from "./config.js";
import { AUDIT_LOG_FILE, CONFIG_FILE, MCPX_HOME, REGISTRY_FILE, SECRETS_DIR, TRASH_DIR } from "./paths.js";
import { PROFILES } from "./profiles.js";
import { formatProxySummary, resolveEffectiveProxySync } from "./proxy.js";
import { loadRegistry } from "./registry.js";

export function buildHelpGuide(): string {
  const config = loadConfig();
  const registry = loadRegistry();
  const projects = Object.values(registry.projects);
  const activeCount = projects.filter(
    (p) => p.enabled && (!p.expiresAt || Date.now() <= Date.parse(p.expiresAt))
  ).length;
  const proxySummary = formatProxySummary(resolveEffectiveProxySync(config));

  const profileLines = Object.values(PROFILES).map(
    (p) =>
      `  - ${p.id} (${p.label}): programs=[${p.allowedPrograms.join(", ")}] | blocked=[${p.sensitiveExact.join(", ")}]`
  );

  return [
    "mcpx v1.0.0 - Multi-project Remote MCP Hub CLI (Windows, Linux, WSL 2)",
    "",
    "HOW TO USE THIS OUTPUT (FOR AI ASSISTANTS):",
    "  Give step-by-step guidance using only the commands, flags, tools, and paths listed below.",
    "  Never ask the user to paste raw Bearer tokens; tell them to run `mcpx rotate <slug>` if leaked.",
    "",
    "CURRENT HUB SETTINGS (no secrets included):",
    `  Config Home    : ${MCPX_HOME}`,
    `  Config File    : ${CONFIG_FILE}`,
    `  Registry File  : ${REGISTRY_FILE}`,
    `  Secrets Folder : ${SECRETS_DIR}`,
    `  Audit Log File : ${AUDIT_LOG_FILE}`,
    `  Trash Folder   : ${TRASH_DIR}`,
    `  Mode           : ${config.mode}`,
    `  Local Hub Addr : http://${config.host}:${config.port}`,
    `  Public Base URL: ${config.publicUrl ?? "(not set yet)"}`,
    `  Proxy Setting  : ${config.proxy} -> ${proxySummary}`,
    `  Auth Required  : ${isAuthRequired(config) ? "yes (Bearer Token / API Key + OAuth 2.1)" : "no"}`,
    `  Rate Limit     : ${config.rateLimitPerMin} req/min per project`,
    `  Projects       : ${activeCount} active / ${projects.length} total (run \`mcpx list\` to inspect)`,
    "",
    "ARCHITECTURE OVERVIEW:",
    "  - Single central HTTP hub (Node.js + TypeScript + Express + @modelcontextprotocol/sdk).",
    "  - Stateless Streamable HTTP MCP transport: clients POST to /mcp/<slug> with Authorization: Bearer <token> or X-API-Key.",
    "  - GET and DELETE on /mcp/<slug> return JSON-RPC -32000 (Method not allowed) by design.",
    "  - Health endpoint: GET /health returns {\"status\":\"ok\",\"service\":\"mcpx-hub\"}.",
    "  - Exposure modes: tailscale (default, optional Tailscale Funnel), local (127.0.0.1 only), custom (your own reverse proxy).",
    "  - Windows+WSL model: install once globally on Windows and register WSL projects with `--wsl <distro>:/linux/path`.",
    "  - Outbound proxy defaults to direct (`none`) while respecting system HTTP_PROXY/HTTPS_PROXY. Set `auto` to probe common local ports (10808, 7890, 2080) or provide an explicit http:// URL.",
    "  - WSL Laravel Sail mode is auto-enabled when vendor/bin/sail and a compose file exist (unless --no-sail is passed).",
    "",
    "CLI COMMANDS (run `mcpx help <command>` for detailed flags):",
    "  mcpx init [--non-interactive] [--mode <tailscale|local|custom>] [--proxy <none|auto|url>] [--port <number>] [--funnel-port <443|8443|10000>]",
    "      Interactive setup wizard for ~/.mcpx/config.json, exposure mode, outbound proxy, and optional Tailscale check.",
    "  mcpx doctor",
    "      Run diagnostics for Node/mcpx config, secrets permissions, outbound HTTPS connectivity (separate from tailscaled), Tailscale status, and local hub health.",
    "  mcpx add [dir] [-n, --name <slug>] [-w, --wsl <distro:/linux/path>] [-p, --profile <profile>] [--perms <list>] [--no-sail] [--ttl <hours>]",
    "      Register a project folder and print its Endpoint URL and one-time Bearer Token (only SHA-256 hash is stored).",
    "  mcpx gsc-add -n <slug> -s <siteUrl> -k <key.json> [--perms read|read,write] [--ttl <hours>]",
    "      Register a Google Search Console MCP endpoint backed by a local Service Account JSON key.",
    "  mcpx gsc-test <slug>",
    "      Verify Google Search Console OAuth, proxy routing, and property access.",
    "  mcpx gsc-link <projectSlug> <gscSlugs...>",
    "      Attach one or more GSC endpoints to a project endpoint so they share one MCP URL.",
    "  mcpx gsc-unlink <projectSlug> <gscSlugs...>",
    "      Detach one or more GSC endpoints from a project endpoint.",
    "  mcpx list [--json]",
    "      List all registered projects and endpoints (no raw tokens).",
    "  mcpx pause <slug> / mcpx resume <slug>",
    "      Temporarily disable or re-enable remote access to an endpoint.",
    "  mcpx rotate <slug>",
    "      Generate a new Bearer Token and immediately invalidate the old one.",
    "  mcpx remove <slug>",
    "      Unregister a project or GSC endpoint from registry.json.",
    "  mcpx config [--port <number>] [--mode <tailscale|local|custom>] [--public-url <url>] [--proxy <none|auto|url>] [--funnel-port <443|8443|10000>]",
    "      View or update Hub settings in ~/.mcpx/config.json.",
    "  mcpx status",
    "      Show hub address, proxy status, Tailscale state, public URL, and endpoint count.",
    "  mcpx up [--port <number>] [--funnel-port <443|8443|10000>]",
    "      Start the Hub (and enable Tailscale Funnel when mode is 'tailscale').",
    "  mcpx down [--funnel-port <443|8443|10000>]",
    "      Disable Tailscale Funnel public exposure.",
    "  mcpx start [--port <number>]",
    "      Start only the local HTTP Hub without touching Tailscale.",
    "  mcpx logs [slug] [-n, --lines <count>]",
    "      Show recent audit log lines from ~/.mcpx/logs/audit.jsonl.",
    "  mcpx help [command]",
    "      Print this guide or detailed flags for a specific command.",
    "",
    "PROJECT PROFILES:",
    ...profileLines,
    "",
    "EXPOSED MCP TOOLS (enabled per project permissions):",
    "  [read]  project_info, list_files, read_file, read_files_batch, search_code, git_status_and_diff",
    "  [write] write_file, edit_file, multi_edit, move_file, delete_file (moves files to ~/.mcpx/.trash)",
    "  [exec]  run_command, run_tests",
    "  [gsc]   gsc_info, gsc_list_sites, gsc_search_analytics, gsc_compare_periods, gsc_quick_wins, gsc_inspect_url, gsc_inspect_urls_batch, gsc_list_sitemaps, gsc_get_sitemap, gsc_submit_sitemap (write)",
    "",
    "SECURITY MODEL:",
    "  - Bearer Token / API Key auth is enabled by default on Tailscale Funnel and custom public modes.",
    "  - Tokens are hashed with SHA-256 and verified with timingSafeEqual.",
    "  - Filesystem sandbox blocks drive/filesystem roots, mcpx directories, absolute paths, '..', symlinks escaping root, .git/, .env* (except example files), and private key/cert/sqlite files.",
    "  - Terminal tool runs with shell: false, extendEnv: false, strict allowlists, and output caps.",
    "",
    "COMMON TROUBLESHOOTING:",
    "  - Run `mcpx doctor` first to separate Node/mcpx outbound connectivity issues from tailscaled issues.",
    "  - Behind a firewall or proxy: set `mcpx config --proxy http://127.0.0.1:<port>` or `mcpx config --proxy auto`.",
    "  - Browser shows \"Method not allowed\" on /mcp/<slug>: expected for GET; test GET /health instead.",
    "  - WSL 2 Tailscale: mcpx checks both `tailscale` and `tailscale.exe` automatically.",
    "  - Check activity or denied requests: run `mcpx logs <slug>`.",
  ].join("\n");
}
