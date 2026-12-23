import fs from "node:fs";
import path from "node:path";
import { configExists, isAuthRequired, loadConfig } from "../core/config.js";
import {
  CONFIG_FILE,
  isWslEnvironment,
  MCPX_HOME,
  REGISTRY_FILE,
  SECRETS_DIR,
} from "../core/paths.js";
import {
  formatProxySummary,
  getTailscaleInstallHint,
  getTailscaleStatus,
  isProxyReachable,
  maskProxyUrl,
  probeCommonProxyPorts,
  readSystemProxyEnv,
  resolveEffectiveProxy,
  resolveFunnelPort,
  testLocalHubHealth,
  testNodeOutboundConnectivity,
} from "../core/proxy.js";
import { isProjectActive, loadRegistry } from "../core/registry.js";
import { renderHeader, ui } from "../core/ui.js";

function mark(status: "ok" | "warn" | "fail" | "info"): string {
  if (status === "ok") return ui.okBadge();
  if (status === "warn") return ui.warnBadge();
  if (status === "fail") return ui.failBadge();
  return ui.infoBadge();
}

function checkPosixMode(targetPath: string, expectedOctal: number): string | null {
  if (process.platform === "win32") return null;
  try {
    const mode = fs.statSync(targetPath).mode & 0o777;
    if (mode !== expectedOctal) {
      return `permissions are 0${mode.toString(8)} (recommended: 0${expectedOctal.toString(8)})`;
    }
    return null;
  } catch {
    return null;
  }
}

export async function runDoctorCommand(): Promise<number> {
  let hasErrors = false;
  const wsl = isWslEnvironment();

  console.log("");
  console.log(renderHeader("mcpx doctor", "diagnostics"));

  // 1. System & Runtime
  console.log(`\n${ui.section("1. System & Runtime")}`);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  console.log(
    `  ${mark(nodeMajor >= 20 ? "ok" : "warn")} Node.js        : v${process.versions.node}${nodeMajor < 20 ? " (Node >= 20 recommended)" : ""}`
  );
  console.log(`  ${mark("info")} Platform       : ${process.platform} (${process.arch})${wsl ? " [WSL 2]" : ""}`);
  console.log(`  ${mark("info")} MCPX_HOME      : ${MCPX_HOME}`);

  // 2. Config, Registry & Secrets Permissions
  console.log(`\n${ui.section("2. Configuration & Security")}`);
  let config;
  try {
    config = loadConfig();
    console.log(
      `  ${mark(configExists() ? "ok" : "warn")} Config file    : ${CONFIG_FILE}${configExists() ? "" : " (not created yet; run `mcpx init`)"}`
    );
  } catch (err) {
    hasErrors = true;
    console.log(`  ${mark("fail")} Config file    : ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let registry;
  try {
    registry = loadRegistry();
    const list = Object.values(registry.projects);
    const active = list.filter((p) => isProjectActive(p).active).length;
    console.log(`  ${mark("ok")} Registry file  : ${REGISTRY_FILE} (${active} active / ${list.length} total)`);
  } catch (err) {
    hasErrors = true;
    console.log(`  ${mark("fail")} Registry file  : ${err instanceof Error ? err.message : String(err)}`);
    registry = { projects: {} };
  }

  const authOn = isAuthRequired(config);
  const authWarn = !authOn && (config.mode === "tailscale" || config.mode === "custom");
  if (authWarn) hasErrors = true;
  console.log(
    `  ${mark(authWarn ? "fail" : authOn ? "ok" : "warn")} Endpoint auth  : ${authOn ? "enabled (Bearer Token / API Key + OAuth 2.1)" : "DISABLED"}`
  );

  if (fs.existsSync(SECRETS_DIR)) {
    if (process.platform === "win32") {
      const count = fs.readdirSync(SECRETS_DIR).length;
      console.log(`  ${mark("ok")} Secrets dir    : ${SECRETS_DIR} (${count} file(s), Windows ACL mode)`);
    } else {
      const dirWarn = checkPosixMode(SECRETS_DIR, 0o700);
      console.log(
        `  ${mark(dirWarn ? "warn" : "ok")} Secrets dir    : ${SECRETS_DIR}${dirWarn ? ` (${dirWarn})` : " (0700)"}`
      );
      for (const file of fs.readdirSync(SECRETS_DIR)) {
        const full = path.join(SECRETS_DIR, file);
        if (!fs.statSync(full).isFile()) continue;
        const fileWarn = checkPosixMode(full, 0o600);
        if (fileWarn) {
          console.log(`  ${mark("warn")}   ${file}: ${fileWarn}`);
        }
      }
    }
  } else {
    console.log(`  ${mark("info")} Secrets dir    : ${SECRETS_DIR} (not created yet)`);
  }

  // 3. Node / mcpx Outbound Network (independent of tailscaled)
  console.log(`\n${ui.section("3. Node/mcpx Outbound Network (independent of tailscaled)")}`);
  const sysEnv = readSystemProxyEnv();
  console.log(
    `  ${mark("info")} Config proxy   : ${config.proxy}`
  );
  console.log(
    `  ${mark("info")} System env     : ${sysEnv ? `${sysEnv.key}=${maskProxyUrl(sysEnv.url)}` : "(not set)"}`
  );
  const effectiveProxy = await resolveEffectiveProxy(config);
  console.log(`  ${mark("info")} Effective      : ${formatProxySummary(effectiveProxy)}`);

  if (effectiveProxy.url) {
    const proxyReachable = await isProxyReachable(effectiveProxy.url, 1500);
    console.log(
      `  ${mark(proxyReachable ? "ok" : "warn")} Proxy port     : ${maskProxyUrl(effectiveProxy.url)} (${proxyReachable ? "reachable" : "NOT reachable"})`
    );
  }

  const probeTarget = config.gsc.tokenUri;
  const nodeNet = await testNodeOutboundConnectivity(effectiveProxy.url, probeTarget, 5000);
  if (nodeNet.ok) {
    console.log(
      `  ${mark("ok")} Node HTTPS     : ${new URL(probeTarget).hostname} reachable (HTTP ${nodeNet.statusCode}, ${nodeNet.latencyMs}ms)`
    );
  } else {
    console.log(
      `  ${mark("warn")} Node HTTPS     : failed to reach ${new URL(probeTarget).hostname} (${nodeNet.error})`
    );
    if (!effectiveProxy.url) {
      const detected = await probeCommonProxyPorts(500);
      if (detected.length > 0) {
        console.log(
          `  ${mark("info")} Hint           : local proxy port(s) detected: ${detected.join(", ")} (set \`mcpx config --proxy ${detected[0]}\` or \`mcpx config --proxy auto\`)`
        );
      }
    }
  }

  // 4. Tailscale Status (separate from Node)
  console.log(`\n${ui.section("4. Tailscale Status (separate from Node/mcpx)")}`);
  const funnelPort = resolveFunnelPort(config.publicUrl, undefined, config.tailscale.funnelPort);
  const ts = await getTailscaleStatus(
    effectiveProxy.url,
    funnelPort,
    config.tailscale.binaryPath
  );
  const hint = getTailscaleInstallHint();

  if (!ts.installed) {
    const sev = config.mode === "tailscale" ? "warn" : "info";
    console.log(`  ${mark(sev)} Tailscale CLI  : not found${config.mode === "tailscale" ? " (optional)" : " (not required for mode=" + config.mode + ")"}`);
    if (config.mode === "tailscale") {
      console.log(`  ${mark("info")} Install hint   : ${hint.displayCommand}`);
      console.log(`  ${mark("info")} Docs           : ${hint.docsUrl}`);
    }
  } else {
    console.log(`  ${mark("ok")} Tailscale CLI  : ${ts.binary}`);
    console.log(
      `  ${mark(ts.running ? "ok" : "warn")} tailscaled     : ${ts.backendState ?? "unknown"}${ts.error ? ` (${ts.error})` : ""}`
    );
    if (ts.publicUrl) {
      console.log(`  ${mark("ok")} Funnel URL     : ${ts.publicUrl}`);
    } else if (!ts.running && config.mode === "tailscale") {
      console.log(`  ${mark("info")} Login hint     : ${hint.loginCommand}`);
    }
  }

  // 5. Local Hub Health
  console.log(`\n${ui.section("5. Local Hub Server")}`);
  const health = await testLocalHubHealth(config.host, config.port, 1500);
  if (health.ok) {
    console.log(`  ${mark("ok")} Hub /health    : http://${config.host}:${config.port}/health responding`);
  } else {
    console.log(
      `  ${mark("info")} Hub /health    : not running at http://${config.host}:${config.port} (start with \`mcpx start\` or \`mcpx up\`)`
    );
  }

  console.log("");
  console.log(
    hasErrors
      ? `  ${ui.red("Result:")} Issues detected — review ${ui.failBadge()} items above.`
      : `  ${ui.green("Result:")} Core checks passed.`
  );
  console.log("");
  return hasErrors ? 1 : 0;
}
