import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { execa } from "execa";
import {
  ALLOWED_FUNNEL_PORTS,
  configExists,
  ExposureModeSchema,
  loadConfig,
  saveConfig,
  validateProxyValue,
  type ExposureMode,
} from "../core/config.js";
import { CONFIG_FILE, ensureRuntimeDirs, isWslEnvironment, MCPX_HOME } from "../core/paths.js";
import {
  formatProxySummary,
  getTailscaleInstallHint,
  getTailscaleStatus,
  probeCommonProxyPorts,
  readSystemProxyEnv,
  resolveEffectiveProxy,
  resolveTailscaleBin,
  testNodeOutboundConnectivity,
} from "../core/proxy.js";
import { renderHeader, ui } from "../core/ui.js";

export interface InitOptions {
  nonInteractive?: boolean;
  mode?: string;
  proxy?: string;
  port?: string;
  funnelPort?: string;
  publicUrl?: string;
}

function isYes(answer: string): boolean {
  const norm = answer.trim().toLowerCase();
  return norm === "y" || norm === "yes";
}

export async function runInitCommand(opts: InitOptions): Promise<void> {
  ensureRuntimeDirs();
  const existed = configExists();
  const config = loadConfig();
  const interactive = !opts.nonInteractive && Boolean(input.isTTY && output.isTTY);
  const rl = interactive ? readline.createInterface({ input, output }) : null;

  try {
    console.log("");
    console.log(renderHeader("mcpx init", "hub setup wizard"));
    console.log(`  ${ui.key("Config directory", 18)} ${MCPX_HOME}`);
    console.log(`  ${ui.key("Config file", 18)} ${CONFIG_FILE}${existed ? ui.dim(" (existing config loaded)") : ui.green(" (new)")}`);
    if (isWslEnvironment()) {
      console.log(`  ${ui.key("Environment", 18)} ${ui.cyan("WSL 2 detected")}`);
    }
    console.log("");

    // 1. Exposure mode
    let mode: ExposureMode = config.mode;
    if (opts.mode) {
      mode = ExposureModeSchema.parse(opts.mode.trim().toLowerCase());
    } else if (rl) {
      console.log("Choose exposure mode:");
      console.log("  1) tailscale  - Optional Tailscale Funnel HTTPS (default)");
      console.log("  2) local      - Bind to localhost (127.0.0.1) only");
      console.log("  3) custom     - Behind your own reverse proxy / custom HTTPS URL");
      const modeAnswer = (await rl.question(`Mode [1=tailscale, 2=local, 3=custom] (default: ${mode}): `))
        .trim()
        .toLowerCase();
      if (modeAnswer === "1" || modeAnswer === "tailscale") mode = "tailscale";
      else if (modeAnswer === "2" || modeAnswer === "local") mode = "local";
      else if (modeAnswer === "3" || modeAnswer === "custom") mode = "custom";
    }
    config.mode = mode;

    // 2. Local Hub port
    if (opts.port) {
      const parsed = Number(opts.port);
      if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
        throw new Error("Invalid --port (must be 1024..65535).");
      }
      config.port = parsed;
    } else if (rl) {
      const portAnswer = (await rl.question(`Local Hub port (default: ${config.port}): `)).trim();
      if (portAnswer) {
        const parsed = Number(portAnswer);
        if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
          throw new Error("Invalid port (must be 1024..65535).");
        }
        config.port = parsed;
      }
    }

    // 3. Mode-specific options
    if (mode === "tailscale") {
      if (opts.funnelPort) {
        const fp = Number(opts.funnelPort);
        if (!ALLOWED_FUNNEL_PORTS.has(fp)) {
          throw new Error("Invalid --funnel-port (allowed: 443, 8443, 10000).");
        }
        config.tailscale.funnelPort = fp;
      } else if (rl) {
        const fpAnswer = (
          await rl.question(`Tailscale Funnel HTTPS port [443, 8443, 10000] (default: ${config.tailscale.funnelPort}): `)
        ).trim();
        if (fpAnswer) {
          const fp = Number(fpAnswer);
          if (!ALLOWED_FUNNEL_PORTS.has(fp)) {
            throw new Error("Invalid Funnel port (allowed: 443, 8443, 10000).");
          }
          config.tailscale.funnelPort = fp;
        }
      }
      config.auth.requireTokenOnPublic = true;
    } else if (mode === "custom") {
      if (opts.publicUrl !== undefined) {
        config.publicUrl = opts.publicUrl.trim() || null;
      } else if (rl) {
        const pubAnswer = (
          await rl.question(`Public HTTPS base URL (current: ${config.publicUrl ?? "none"}): `)
        ).trim();
        if (pubAnswer) config.publicUrl = pubAnswer;
      }
      config.auth.requireTokenOnPublic = true;
    } else {
      config.publicUrl = opts.publicUrl?.trim() || null;
    }

    // 4. Outbound proxy configuration
    if (opts.proxy !== undefined) {
      config.proxy = validateProxyValue(opts.proxy);
    } else {
      const sysEnv = readSystemProxyEnv();
      if (sysEnv) {
        console.log(`\nSystem proxy env detected: ${sysEnv.key}=${sysEnv.url}`);
      }
      const probeTarget = config.gsc.tokenUri;
      console.log(`\nChecking direct Node outbound connectivity to ${new URL(probeTarget).hostname}...`);
      const initialProbe = await testNodeOutboundConnectivity(sysEnv?.url ?? null, probeTarget, 4000);

      if (initialProbe.ok) {
        console.log(`  OK: Connected (${initialProbe.statusCode ?? "TLS"} in ${initialProbe.latencyMs}ms).`);
        if (rl) {
          const proxyAnswer = (
            await rl.question(
              `Outbound proxy [none / auto / http://host:port] (default: ${config.proxy}): `
            )
          ).trim();
          if (proxyAnswer) {
            config.proxy = validateProxyValue(proxyAnswer);
          }
        }
      } else {
        console.log(`  WARNING: Direct connection failed (${initialProbe.error}).`);
        const detected = await probeCommonProxyPorts(600);
        if (detected.length > 0) {
          console.log(`  Found listening local proxy port(s): ${detected.join(", ")}`);
        } else {
          console.log("  No common local proxy ports (10808, 7890, 2080) are listening right now.");
        }

        if (rl) {
          const defaultChoice = detected.length > 0 ? detected[0] : "none";
          const promptText =
            detected.length > 0
              ? `Proxy setting [none / auto / http://host:port] (suggested: ${defaultChoice}): `
              : `Proxy setting [none / auto / http://host:port] (default: ${config.proxy}): `;
          const proxyAnswer = (await rl.question(promptText)).trim();
          config.proxy = validateProxyValue(proxyAnswer || defaultChoice);
        } else {
          console.log(
            "  Tip: rerun with `--proxy auto` or `--proxy http://127.0.0.1:<port>` if a proxy is required."
          );
        }
      }
    }

    const effectiveProxy = await resolveEffectiveProxy(config);

    // 5. Save config
    saveConfig(config);
    console.log(`\n${ui.okBadge()} Saved config to ${ui.bold(CONFIG_FILE)}`);
    console.log(`  ${ui.key("Mode")} ${ui.cyan(config.mode)}`);
    console.log(`  ${ui.key("Local Hub")} http://${config.host}:${config.port}`);
    console.log(`  ${ui.key("Outbound Proxy")} ${formatProxySummary(effectiveProxy)}`);
    console.log(
      `  Auth           : ${
        mode === "local"
          ? config.auth.requireToken
            ? "enabled (Bearer Token / API Key)"
            : "disabled"
          : "enabled by default (Bearer Token / API Key + OAuth 2.1)"
      }`
    );

    // 6. Optional Tailscale check (never auto-install without explicit y/N)
    if (mode === "tailscale") {
      console.log("\nChecking Tailscale (optional, never installed automatically)...");
      const ts = await getTailscaleStatus(
        effectiveProxy.url,
        config.tailscale.funnelPort,
        config.tailscale.binaryPath
      );
      const hint = getTailscaleInstallHint();

      if (!ts.installed) {
        console.log(`  Tailscale CLI was not found on ${hint.platformLabel}.`);
        console.log(`  Manual install command: ${hint.displayCommand}`);
        console.log(`  Docs: ${hint.docsUrl}`);
        if (rl) {
          const runInstall = await rl.question("Run this install command now? [y/N]: ");
          if (isYes(runInstall)) {
            console.log(`Running: ${hint.displayCommand}`);
            await execa(hint.installCmd, hint.installArgs, { stdio: "inherit", reject: false });
          } else {
            console.log("Skipped Tailscale installation. You can still run `mcpx start` locally.");
          }
        }
      } else if (!ts.running) {
        console.log(`  Tailscale CLI found: ${ts.binary}`);
        console.log(`  State: ${ts.backendState ?? "unknown"}${ts.error ? ` (${ts.error})` : ""}`);
        console.log(`  Manual login command: ${hint.loginCommand}`);
        if (rl) {
          const runLogin = await rl.question("Run `tailscale up` now? [y/N]: ");
          if (isYes(runLogin)) {
            const bin = resolveTailscaleBin(config.tailscale.binaryPath);
            await execa(bin, ["up"], { stdio: "inherit", reject: false });
          } else {
            console.log("Skipped Tailscale login.");
          }
        }
      } else {
        console.log(`  OK: Tailscale is running (${ts.binary}).`);
        if (ts.publicUrl) {
          config.publicUrl = ts.publicUrl;
          saveConfig(config);
          console.log(`  Saved publicUrl: ${ts.publicUrl}`);
        }
      }
    }

    console.log(`\n${ui.section("Next steps")}`);
    console.log(`  1. Check your setup     : ${ui.boldCyan("mcpx doctor")}`);
    console.log(`  2. Register a project   : ${ui.boldCyan("mcpx add <project-dir>")}`);
    console.log(
      mode === "tailscale"
        ? `  3. Start Hub + Funnel   : ${ui.boldCyan("mcpx up")}   ${ui.dim("(or local-only: mcpx start)")}`
        : `  3. Start local Hub      : ${ui.boldCyan("mcpx start")}`
    );
    console.log("");
  } finally {
    rl?.close();
  }
}
