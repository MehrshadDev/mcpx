#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { readRecentAuditLogs } from "../core/audit.js";
import {
  ExposureModeSchema,
  getHubBaseUrl,
  isAuthRequired,
  loadConfig,
  saveConfig,
  validateProxyValue,
} from "../core/config.js";
import {
  GSC_READONLY_SCOPE,
  GSC_WRITE_SCOPE,
  listGscSites,
  loadAndValidateKeyFile,
} from "../core/gscClient.js";
import { buildHelpGuide } from "../core/help.js";
import {
  assertSafeProjectRoot,
  CONFIG_FILE,
  ensureRuntimeDirs,
  lockSecretFilePermissions,
  REGISTRY_FILE,
  SECRETS_DIR,
  wslShorthandToUnc,
} from "../core/paths.js";
import {
  applyProxyEnvToProcess,
  disableTailscaleFunnel,
  enableTailscaleFunnel,
  formatProxySummary,
  getTailscaleInstallHint,
  getTailscaleStatus,
  isProxyReachable,
  maskProxyUrl,
  resolveEffectiveProxy,
  resolveFunnelPort,
} from "../core/proxy.js";
import { detectProfile, detectSail, PROFILES, type ProjectProfile } from "../core/profiles.js";
import {
  createGscEntry,
  createProjectEntry,
  generateToken,
  getEndpointUrl,
  isProjectActive,
  loadRegistry,
  normalizeSiteUrl,
  PermissionSchema,
  ProfileSchema,
  saveRegistry,
  slugify,
  type Permission,
} from "../core/registry.js";
import { startHubServer } from "../server/hub.js";
import { renderHeader, ui } from "../core/ui.js";
import { runDoctorCommand } from "./doctor.js";
import { runInitCommand } from "./init.js";

const program = new Command();

program
  .name("mcpx")
  .description("Multi-project Remote MCP Hub CLI (Windows, Linux, WSL 2)")
  .version("1.0.0");

program.addHelpCommand(false);

program
  .command("help")
  .description("Show concise CLI command reference")
  .argument("[command]", "Show detailed CLI options for a specific command")
  .action((cmdName?: string) => {
    if (cmdName) {
      const target = program.commands.find((c) => c.name() === cmdName);
      if (!target) {
        console.error(`Unknown command: ${cmdName}`);
        console.error("Run `mcpx help` to see all available commands.");
        process.exit(1);
      }
      target.outputHelp();
      return;
    }
    console.log(buildHelpGuide());
  });

program
  .command("init")
  .description("Interactive setup wizard for ~/.mcpx/config.json, proxy, and optional Tailscale")
  .option("--non-interactive", "Run without interactive prompts")
  .option("--mode <mode>", "Exposure mode: tailscale, local, or custom")
  .option("--proxy <value>", "Outbound proxy: none, auto, or http://host:port")
  .option("--port <number>", "Local HTTP server port")
  .option("--funnel-port <number>", "Tailscale Funnel HTTPS port (443, 8443, 10000)")
  .option("--public-url <url>", "Public HTTPS base URL (for custom mode)")
  .action(async (opts) => {
    try {
      await runInitCommand(opts);
    } catch (err) {
      console.error("ERROR:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("doctor")
  .description("Diagnose Node/mcpx config, outbound connectivity, secrets permissions, Tailscale, and Hub health")
  .action(async () => {
    const code = await runDoctorCommand();
    process.exit(code);
  });

program
  .command("add")
  .description("Register the current (or specified) project folder in mcpx")
  .argument("[dir]", "Project directory path (local path or \\\\wsl.localhost\\...)", ".")
  .option("-n, --name <slug>", "Custom URL slug for this project")
  .option("-w, --wsl <spec>", "WSL shorthand (when running on Windows): <distro>:/absolute/linux/path")
  .option("-p, --profile <profile>", "Project profile (laravel-react, laravel, wordpress, node-web, python, generic)")
  .option("--perms <list>", "Comma-separated permissions (read,write,exec)", "read,write,exec")
  .option("--no-sail", "Disable automatic Laravel Sail detection for WSL projects")
  .option("--ttl <hours>", "Optional auto-expiry in hours")
  .action(
    (
      dir: string,
      opts: { name?: string; wsl?: string; profile?: string; perms: string; sail: boolean; ttl?: string }
    ) => {
      try {
        const config = loadConfig();
        const targetDir = opts.wsl ? wslShorthandToUnc(opts.wsl).uncPath : dir;
        const resolved = assertSafeProjectRoot(targetDir);
        const registry = loadRegistry();
        const baseName =
          resolved.runtime === "wsl" && resolved.wslPath
            ? path.posix.basename(resolved.wslPath)
            : path.basename(resolved.rootPath);
        const slug = slugify(opts.name ?? baseName);

        if (registry.projects[slug]) {
          console.error(`Project "${slug}" already exists. Use --name for another slug or remove it first.`);
          process.exit(1);
        }

        const profile: ProjectProfile = opts.profile
          ? ProfileSchema.parse(opts.profile)
          : detectProfile(resolved.rootPath);
        if (profile === "gsc") {
          throw new Error("Profile 'gsc' is reserved for Google Search Console. Use `mcpx gsc-add` instead.");
        }

        const useSail = resolved.runtime === "wsl" && opts.sail && detectSail(resolved.rootPath);

        const permissions: Permission[] = opts.perms
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => PermissionSchema.parse(p));

        const ttlHours = opts.ttl ? Number(opts.ttl) : undefined;
        if (ttlHours !== undefined && (!Number.isFinite(ttlHours) || ttlHours <= 0)) {
          throw new Error("--ttl must be a positive number of hours.");
        }

        const { entry, rawToken } = createProjectEntry({
          slug,
          rootPath: resolved.rootPath,
          runtime: resolved.runtime,
          wslDistro: resolved.wslDistro,
          wslPath: resolved.wslPath,
          useSail,
          profile,
          permissions,
          ttlHours,
        });

        registry.projects[slug] = entry;
        saveRegistry(registry);

        const runtimeText =
          entry.runtime === "wsl"
            ? `WSL (${entry.wslDistro}:${entry.wslPath})`
            : entry.runtime === "linux"
              ? "Linux"
              : "Windows";

        console.log("\nProject registered successfully:\n");
        console.log(`  Slug        : ${entry.slug}`);
        console.log(`  Runtime     : ${runtimeText}`);
        if (entry.useSail) console.log("  Laravel Sail: enabled (Docker)");
        console.log(`  Path        : ${entry.rootPath}`);
        console.log(`  Profile     : ${entry.profile} (${PROFILES[entry.profile].label})`);
        console.log(`  Permissions : ${entry.permissions.join(", ")}`);
        if (entry.expiresAt) console.log(`  Expires At  : ${entry.expiresAt}`);
        console.log(`  Endpoint    : ${getEndpointUrl(config, entry.slug)}`);
        console.log(`  Bearer Token: ${rawToken}`);
        console.log("\nSave this token now; only its SHA-256 hash is stored.\n");
      } catch (err) {
        console.error("ERROR:", err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    }
  );

program
  .command("gsc-add")
  .description("Register a Google Search Console MCP endpoint backed by a local Service Account JSON key")
  .requiredOption("-n, --name <slug>", "Custom URL slug (e.g. gsc-mysite)")
  .requiredOption("-s, --site <siteUrl>", "Search Console property (e.g. sc-domain:example.com or https://example.com/)")
  .requiredOption("-k, --key <jsonPath>", "Path to downloaded Google Service Account JSON key file")
  .option("--perms <list>", "Permissions: 'read' (default) or 'read,write' (adds gsc_submit_sitemap)", "read")
  .option("--ttl <hours>", "Optional auto-expiry in hours")
  .action(async (opts: { name: string; site: string; key: string; perms: string; ttl?: string }) => {
    try {
      ensureRuntimeDirs();
      const config = loadConfig();
      const registry = loadRegistry();
      const slug = slugify(opts.name);
      if (registry.projects[slug]) {
        console.error(`Endpoint "${slug}" already exists. Use --name for another slug or remove it first.`);
        process.exit(1);
      }

      const siteUrl = normalizeSiteUrl(opts.site);
      const srcKeyPath = path.resolve(opts.key);
      const keyData = loadAndValidateKeyFile(srcKeyPath);

      const permissions: Permission[] = Array.from(
        new Set(
          opts.perms
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => PermissionSchema.parse(p))
        )
      );
      if (permissions.length === 0) {
        throw new Error("At least 'read' permission is required.");
      }
      if (permissions.includes("exec")) {
        throw new Error("GSC endpoints only support 'read' and 'write' permissions (not 'exec').");
      }

      const ttlHours = opts.ttl ? Number(opts.ttl) : undefined;
      if (ttlHours !== undefined && (!Number.isFinite(ttlHours) || ttlHours <= 0)) {
        throw new Error("--ttl must be a positive number of hours.");
      }

      const destKeyPath = path.join(SECRETS_DIR, `gsc-${slug}.json`);
      fs.copyFileSync(srcKeyPath, destKeyPath);
      const locked = await lockSecretFilePermissions(destKeyPath);

      const { entry, rawToken } = createGscEntry({
        slug,
        siteUrl,
        keyFile: destKeyPath,
        serviceEmail: keyData.client_email,
        permissions,
        ttlHours,
      });

      registry.projects[slug] = entry;
      saveRegistry(registry);

      console.log("\nGoogle Search Console endpoint registered:\n");
      console.log(`  Slug        : ${entry.slug}`);
      console.log(`  Site        : ${siteUrl}`);
      console.log(`  ServiceAcct : ${keyData.client_email}`);
      console.log(`  Key Stored  : ${destKeyPath}${locked ? " (permissions locked)" : " (warning: could not tighten permissions automatically)"}`);
      console.log(`  Permissions : ${entry.permissions.join(", ")}`);
      console.log(`  OAuth Scope : ${entry.permissions.includes("write") ? GSC_WRITE_SCOPE : GSC_READONLY_SCOPE}`);
      if (entry.expiresAt) console.log(`  Expires At  : ${entry.expiresAt}`);
      console.log(`  Endpoint    : ${getEndpointUrl(config, entry.slug)}`);
      console.log(`  Bearer Token: ${rawToken}`);
      console.log("\nSave this token now; only its SHA-256 hash is stored.");
      console.log("You can now safely delete the original key JSON copy from your Downloads folder.");
      console.log(`Next step: run \`mcpx gsc-test ${entry.slug}\` to verify live access.\n`);
    } catch (err) {
      console.error("ERROR:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("gsc-test <slug>")
  .description("Test Google Search Console auth, proxy routing, and property access for a registered GSC endpoint")
  .action(async (slug: string) => {
    try {
      const config = loadConfig();
      const registry = loadRegistry();
      const entry = registry.projects[slug];
      if (!entry || entry.kind !== "gsc" || !entry.gsc) {
        console.error(`GSC endpoint not found: ${slug}`);
        process.exit(1);
      }

      const effectiveProxy = await resolveEffectiveProxy(config);
      const scopes = entry.permissions.includes("write") ? [GSC_WRITE_SCOPE] : [GSC_READONLY_SCOPE];
      console.log(`Testing GSC endpoint: ${entry.slug}`);
      console.log(`  Site        : ${entry.gsc.siteUrl}`);
      console.log(`  ServiceAcct : ${entry.gsc.serviceEmail}`);
      console.log(`  Proxy       : ${formatProxySummary(effectiveProxy)}`);
      console.log(`  OAuth Scope : ${scopes[0]}`);

      const sites = await listGscSites(entry.gsc, scopes);
      console.log(`  Sites found : ${sites.length}`);
      const match = sites.find((s) => s.siteUrl.toLowerCase() === entry.gsc!.siteUrl.toLowerCase());
      if (match) {
        console.log(`\nOK: Verified access to ${match.siteUrl} (${match.permissionLevel}).\n`);
        return;
      }

      console.warn(`\nWARNING: Configured property "${entry.gsc.siteUrl}" was NOT returned in site list.`);
      if (sites.length > 0) {
        console.warn("Properties accessible to this service account:");
        for (const s of sites) console.warn(`  - ${s.siteUrl} (${s.permissionLevel})`);
      } else {
        console.warn("No properties returned. Verify the service account email is added in Search Console Users & permissions.");
      }
      process.exit(1);
    } catch (err) {
      console.error("\nFAILED:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("gsc-link <projectSlug> <gscSlugs...>")
  .description("Attach one or more registered GSC endpoints to a project endpoint so they share one MCP URL")
  .action((projectSlug: string, gscSlugs: string[]) => {
    const config = loadConfig();
    const registry = loadRegistry();
    const project = registry.projects[projectSlug];
    if (!project || project.kind !== "project") {
      console.error(`Project endpoint not found: ${projectSlug}`);
      process.exit(1);
    }
    const next = new Set(project.linkedGsc ?? []);
    for (const gscSlug of gscSlugs) {
      const target = registry.projects[gscSlug];
      if (!target || target.kind !== "gsc" || !target.gsc) {
        console.error(`GSC endpoint not found: ${gscSlug}`);
        process.exit(1);
      }
      next.add(gscSlug);
    }
    project.linkedGsc = Array.from(next);
    saveRegistry(registry);
    console.log(`Linked GSC to "${projectSlug}": ${project.linkedGsc.join(", ")}`);
    console.log(`Unified endpoint: ${getEndpointUrl(config, project.slug)}`);
    console.log("Note: reconnect/refresh this connector in your MCP client so new gsc_* tools are loaded.");
  });

program
  .command("gsc-unlink <projectSlug> <gscSlugs...>")
  .description("Detach one or more GSC endpoints from a project endpoint")
  .action((projectSlug: string, gscSlugs: string[]) => {
    const registry = loadRegistry();
    const project = registry.projects[projectSlug];
    if (!project || project.kind !== "project") {
      console.error(`Project endpoint not found: ${projectSlug}`);
      process.exit(1);
    }
    const drop = new Set(gscSlugs);
    project.linkedGsc = (project.linkedGsc ?? []).filter((s) => !drop.has(s));
    saveRegistry(registry);
    if (project.linkedGsc.length > 0) {
      console.log(`Remaining linked GSC on "${projectSlug}": ${project.linkedGsc.join(", ")}`);
    } else {
      console.log(`All GSC endpoints detached from "${projectSlug}".`);
    }
  });

program
  .command("list")
  .description("List all registered projects and endpoints")
  .option("--json", "Output raw JSON summary (no tokens)")
  .action((opts: { json?: boolean }) => {
    const config = loadConfig();
    const registry = loadRegistry();
    const list = Object.values(registry.projects);
    if (list.length === 0) {
      if (opts.json) {
        console.log("[]");
      } else {
        console.log("No endpoints registered yet. Run `mcpx add` or `mcpx gsc-add`.");
      }
      return;
    }

    const ordered = [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "project" ? -1 : 1;
      return a.slug.localeCompare(b.slug);
    });

    const runtimeTag = (p: (typeof ordered)[number]) => {
      if (p.kind === "gsc") return "gsc-api";
      if (p.runtime === "wsl") return p.useSail ? "wsl+sail" : "wsl";
      if (p.runtime === "linux") return "linux";
      return "win";
    };

    if (opts.json) {
      const items = ordered.map((p) => {
        const state = isProjectActive(p);
        return {
          slug: p.slug,
          kind: p.kind,
          status: state.active ? "active" : (state.reason ?? "inactive"),
          runtime: runtimeTag(p),
          profile: p.profile,
          permissions: p.permissions,
          tokenPreview: p.tokenPreview,
          endpoint: getEndpointUrl(config, p.slug),
          target:
            p.kind === "gsc" && p.gsc
              ? p.gsc.siteUrl
              : p.runtime === "wsl" && p.wslPath
                ? `${p.wslDistro}:${p.wslPath}`
                : p.rootPath,
          linkedGsc: p.linkedGsc ?? [],
          expiresAt: p.expiresAt,
        };
      });
      console.log(JSON.stringify(items, null, 2));
      return;
    }

    const activeCount = ordered.filter((p) => isProjectActive(p).active).length;
    const baseUrl = getHubBaseUrl(config);

    console.log("");
    console.log(renderHeader("mcpx endpoints", `${activeCount} active / ${ordered.length} total`));
    console.log(`  ${ui.key("Base URL", 10)} ${ui.green(baseUrl)}`);
    console.log(`  ${ui.rule(58)}`);

    for (const p of ordered) {
      const state = isProjectActive(p);
      const statusLabel = state.active ? "ACTIVE" : (state.reason ?? "INACTIVE").toUpperCase();
      const dot = state.active ? ui.green("\u25cf") : ui.yellow("\u25cb");
      const badge = state.active
        ? ui.green(`[${statusLabel}]`)
        : ui.yellow(`[${statusLabel}]`);

      const runtime = runtimeTag(p);
      const typeLine =
        p.kind === "gsc"
          ? `${runtime} \u00b7 Search Console`
          : `${runtime} \u00b7 ${p.profile}`;

      const target =
        p.kind === "gsc" && p.gsc
          ? p.gsc.siteUrl
          : p.runtime === "wsl" && p.wslPath
            ? `${p.wslDistro}:${p.wslPath}`
            : p.rootPath;

      console.log("");
      console.log(`  ${dot} ${ui.boldCyan(p.slug)}  ${badge}`);
      console.log(`    ${ui.key("Type", 10)} ${typeLine}`);
      console.log(
        `    ${ui.key("Perms", 10)} ${p.permissions.join(", ")}  ${ui.dim("|")}  ${ui.dim("Token:")} ${p.tokenPreview}`
      );
      console.log(`    ${ui.key("Target", 10)} ${target}`);
      console.log(`    ${ui.key("Endpoint", 10)} ${getEndpointUrl(config, p.slug)}`);
      if (p.linkedGsc && p.linkedGsc.length > 0) {
        console.log(`    ${ui.key("LinkedGSC", 10)} ${p.linkedGsc.join(", ")}`);
      }
      if (p.expiresAt) {
        console.log(`    ${ui.key("Expires", 10)} ${p.expiresAt}`);
      }
    }
    console.log("");
  });

program
  .command("pause <slug>")
  .description("Temporarily disable remote access to a project or endpoint")
  .action((slug: string) => {
    const registry = loadRegistry();
    const project = registry.projects[slug];
    if (!project) {
      console.error(`Project not found: ${slug}`);
      process.exit(1);
    }
    project.enabled = false;
    saveRegistry(registry);
    console.log(`Paused "${slug}". Remote access is now blocked.`);
  });

program
  .command("resume <slug>")
  .description("Re-enable remote access to a paused project or endpoint")
  .action((slug: string) => {
    const registry = loadRegistry();
    const project = registry.projects[slug];
    if (!project) {
      console.error(`Project not found: ${slug}`);
      process.exit(1);
    }
    project.enabled = true;
    saveRegistry(registry);
    console.log(`Resumed "${slug}".`);
  });

program
  .command("rotate <slug>")
  .description("Generate a new Bearer Token for a project (immediately revokes the old one)")
  .action((slug: string) => {
    const registry = loadRegistry();
    const project = registry.projects[slug];
    if (!project) {
      console.error(`Project not found: ${slug}`);
      process.exit(1);
    }
    const { rawToken, tokenHash, tokenPreview } = generateToken();
    project.tokenHash = tokenHash;
    project.tokenPreview = tokenPreview;
    saveRegistry(registry);
    console.log(`\nToken rotated for "${slug}":`);
    console.log(`  New Bearer Token: ${rawToken}\n`);
  });

program
  .command("remove <slug>")
  .description("Unregister a project or GSC endpoint from mcpx")
  .action((slug: string) => {
    const registry = loadRegistry();
    const existing = registry.projects[slug];
    if (!existing) {
      console.error(`Project not found: ${slug}`);
      process.exit(1);
    }
    delete registry.projects[slug];
    for (const p of Object.values(registry.projects)) {
      if (p.linkedGsc && p.linkedGsc.includes(slug)) {
        p.linkedGsc = p.linkedGsc.filter((s) => s !== slug);
      }
    }
    saveRegistry(registry);
    console.log(`Removed "${slug}" from registry.`);
    if (existing.kind === "gsc" && existing.gsc?.keyFile) {
      console.log(`Note: key file kept at ${existing.gsc.keyFile} (delete manually if no longer needed).`);
    }
  });

program
  .command("config")
  .description("View or update hub settings in ~/.mcpx/config.json")
  .option("--port <number>", "Local HTTP server port")
  .option("--mode <mode>", "Exposure mode: tailscale, local, or custom")
  .option("--public-url <url>", "Public HTTPS base URL (e.g. Tailscale Funnel or reverse proxy URL)")
  .option("--proxy <value>", "Outbound proxy: none, auto, or http://host:port")
  .option("--funnel-port <number>", "Default Tailscale Funnel HTTPS port (443, 8443, 10000)")
  .action(
    (opts: {
      port?: string;
      mode?: string;
      publicUrl?: string;
      proxy?: string;
      funnelPort?: string;
    }) => {
      try {
        const config = loadConfig();
        if (opts.port) {
          const port = Number(opts.port);
          if (!Number.isInteger(port) || port < 1024 || port > 65535) {
            throw new Error("Invalid port (must be 1024..65535).");
          }
          config.port = port;
        }
        if (opts.mode) {
          config.mode = ExposureModeSchema.parse(opts.mode.trim().toLowerCase());
        }
        if (opts.publicUrl !== undefined) {
          config.publicUrl = opts.publicUrl.trim() || null;
        }
        if (opts.proxy !== undefined) {
          config.proxy = validateProxyValue(opts.proxy);
        }
        if (opts.funnelPort) {
          config.tailscale.funnelPort = resolveFunnelPort(null, opts.funnelPort);
        }
        saveConfig(config);
        console.log(`Config file   : ${CONFIG_FILE}`);
        console.log(`Registry file : ${REGISTRY_FILE}`);
        console.log(`Mode          : ${config.mode}`);
        console.log(`Host / Port   : ${config.host}:${config.port}`);
        console.log(`Funnel Port   : ${config.tailscale.funnelPort}`);
        console.log(`Proxy Setting : ${config.proxy}`);
        console.log(`Public URL    : ${config.publicUrl ?? "(not set yet)"}`);
        console.log(`Auth Required : ${isAuthRequired(config) ? "yes" : "no"}`);
      } catch (err) {
        console.error("ERROR:", err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    }
  );

program
  .command("status")
  .description("Check proxy, Tailscale Funnel, and registered projects")
  .action(async () => {
    const config = loadConfig();
    const registry = loadRegistry();
    const effectiveProxy = await resolveEffectiveProxy(config);
    const proxyOk = effectiveProxy.url ? await isProxyReachable(effectiveProxy.url) : false;
    const funnelPort = resolveFunnelPort(
      config.publicUrl,
      undefined,
      config.tailscale.funnelPort
    );
    const ts = await getTailscaleStatus(
      effectiveProxy.url,
      funnelPort,
      config.tailscale.binaryPath
    );

    console.log("");
    console.log(renderHeader("mcpx status", config.mode));
    console.log(`  ${ui.key("Local Hub Addr")} http://${config.host}:${config.port}`);
    console.log(
      `  ${ui.key("Proxy Config")} ${config.proxy} ${ui.dim("->")} ${formatProxySummary(effectiveProxy)}${
        effectiveProxy.url ? ` ${proxyOk ? ui.green("(reachable)") : ui.yellow("(NOT reachable)")}` : ""
      }`
    );
    console.log(`  ${ui.key("Auth Required")} ${isAuthRequired(config) ? ui.green("yes") : ui.red("NO")}`);
    console.log(`  ${ui.key("Funnel Port")} ${funnelPort}`);
    console.log(`  ${ui.key("Tailscale CLI")} ${ts.installed ? ts.binary : ui.yellow("NOT installed")}`);
    if (ts.installed) {
      console.log(
        `  ${ui.key("Tailscale State")} ${ts.running ? ui.green(ts.backendState ?? "Running") : ui.yellow(ts.backendState ?? "unknown")}${ts.error ? ui.dim(` (${ts.error})`) : ""}`
      );
      if (ts.publicUrl) console.log(`  ${ui.key("Tailscale URL")} ${ui.green(ts.publicUrl)}`);
    }
    console.log(`  ${ui.key("Saved PublicURL")} ${config.publicUrl ?? ui.dim("(not set yet)")}`);
    console.log(`  ${ui.key("Endpoints")} ${ui.bold(String(Object.keys(registry.projects).length))}`);
    console.log("");
  });

program
  .command("up")
  .description("Start the Hub (and enable Tailscale Funnel when mode is 'tailscale')")
  .option("--port <number>", "Override configured port")
  .option("--funnel-port <number>", "Tailscale Funnel HTTPS port (443, 8443, 10000)")
  .action(async (opts: { port?: string; funnelPort?: string }) => {
    const config = loadConfig();
    const port = opts.port ? Number(opts.port) : config.port;
    const effectiveProxy = await resolveEffectiveProxy(config);

    if (effectiveProxy.url) {
      const proxyOk = await isProxyReachable(effectiveProxy.url);
      console.log(
        `Outbound proxy : ${formatProxySummary(effectiveProxy)} (${proxyOk ? "reachable" : "NOT reachable"})`
      );
      if (!proxyOk) {
        console.warn(
          `Warning: proxy ${maskProxyUrl(effectiveProxy.url)} is not listening. Outbound connections may fail.`
        );
      }
      applyProxyEnvToProcess(effectiveProxy.url);
    } else {
      console.log("Outbound proxy : direct (no proxy)");
    }

    if (config.mode === "local" || config.mode === "custom") {
      if (config.mode === "custom" && !isAuthRequired(config)) {
        console.error(
          "SECURITY ERROR: Bearer Token authentication must be enabled when exposing mcpx publicly (auth.requireTokenOnPublic=true)."
        );
        process.exit(1);
      }
      startHubServer({ portOverride: port, effectiveProxy });
      return;
    }

    // Tailscale Funnel mode
    if (!isAuthRequired(config)) {
      console.error(
        "SECURITY ERROR: Refusing to enable Tailscale Funnel with authentication disabled. Set auth.requireTokenOnPublic=true in ~/.mcpx/config.json."
      );
      process.exit(1);
    }

    let funnelPort: number;
    try {
      funnelPort = resolveFunnelPort(
        config.publicUrl,
        opts.funnelPort,
        config.tailscale.funnelPort
      );
    } catch (err) {
      console.error("ERROR:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }

    const before = await getTailscaleStatus(
      effectiveProxy.url,
      funnelPort,
      config.tailscale.binaryPath
    );
    const hint = getTailscaleInstallHint();

    if (!before.installed) {
      console.error("Tailscale CLI was not found (mcpx never installs Tailscale automatically).");
      console.error(`Manual install command: ${hint.displayCommand}`);
      console.error("Alternatively, run `mcpx init` to switch mode to `local` or `custom`, or run `mcpx start`.");
      process.exit(1);
    }
    if (!before.running) {
      console.error(
        `Tailscale is not running (${before.backendState ?? "unknown"}). ${before.error ?? `Run \`${hint.loginCommand}\` first.`}`
      );
      process.exit(1);
    }

    const funnel = await enableTailscaleFunnel(
      port,
      effectiveProxy.url,
      funnelPort,
      config.tailscale.binaryPath
    );
    if (funnel.output) console.log(funnel.output);
    if (!funnel.ok) {
      console.error(
        "Failed to enable Tailscale Funnel. If a link appeared above, open it once to enable Funnel, then rerun `mcpx up`."
      );
      process.exit(1);
    }

    const after = await getTailscaleStatus(
      effectiveProxy.url,
      funnelPort,
      config.tailscale.binaryPath
    );
    if (after.publicUrl) {
      config.publicUrl = after.publicUrl;
      config.tailscale.funnelPort = funnelPort;
      saveConfig(config);
      console.log(`Public URL saved: ${after.publicUrl}`);
    }

    startHubServer({ portOverride: port, effectiveProxy });
  });

program
  .command("down")
  .description("Disable Tailscale Funnel public exposure")
  .option("--funnel-port <number>", "Tailscale Funnel HTTPS port to disable (443, 8443, 10000)")
  .action(async (opts: { funnelPort?: string }) => {
    const config = loadConfig();
    const effectiveProxy = await resolveEffectiveProxy(config);
    let funnelPort: number;
    try {
      funnelPort = resolveFunnelPort(
        config.publicUrl,
        opts.funnelPort,
        config.tailscale.funnelPort
      );
    } catch (err) {
      console.error("ERROR:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    const res = await disableTailscaleFunnel(
      effectiveProxy.url,
      funnelPort,
      config.tailscale.binaryPath
    );
    if (res.output) console.log(res.output);
    if (!res.ok) {
      console.error("Could not disable Tailscale Funnel.");
      process.exit(1);
    }
    console.log(`Tailscale Funnel disabled on port ${funnelPort}.`);
  });

program
  .command("logs")
  .description("Show recent audit log entries")
  .argument("[slug]", "Optional project slug filter")
  .option("-n, --lines <count>", "Number of lines to display", "25")
  .action((slug: string | undefined, opts: { lines: string }) => {
    const count = Math.max(1, Number(opts.lines) || 25);
    const entries = readRecentAuditLogs(count, slug);
    if (entries.length === 0) {
      console.log("No audit logs yet.");
      return;
    }
    for (const line of entries) console.log(line);
  });

program
  .command("start")
  .description("Start only the local MCP HTTP Hub (without touching Tailscale)")
  .option("--port <number>", "Override configured port")
  .action(async (opts: { port?: string }) => {
    const config = loadConfig();
    const effectiveProxy = await resolveEffectiveProxy(config);
    if (effectiveProxy.url) {
      applyProxyEnvToProcess(effectiveProxy.url);
    }
    const port = opts.port ? Number(opts.port) : undefined;
    startHubServer({ portOverride: port, effectiveProxy });
  });

await program.parseAsync(process.argv);
