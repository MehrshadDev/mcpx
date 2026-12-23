import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { logAudit } from "../core/audit.js";
import { isAuthRequired, loadConfig } from "../core/config.js";
import { getBaseUrl, verifyOAuthAccessTokenDetailed } from "../core/oauth.js";
import { formatProxySummary, type EffectiveProxy, resolveEffectiveProxySync } from "../core/proxy.js";
import {
  getEndpointUrl,
  isProjectActive,
  loadRegistry,
  verifyGlobalApiKey,
  verifyProjectToken,
  type ProjectEntry,
} from "../core/registry.js";
import { createGscMcpServer, registerGscTools } from "../tools/gscTools.js";
import { createProjectMcpServer } from "../tools/registerTools.js";
import { renderHeader, ui } from "../core/ui.js";
import { registerOAuthRoutes } from "./oauthRoutes.js";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/i;
const rateBuckets = new Map<string, number[]>();

function checkRateLimit(slug: string, maxPerMin: number): boolean {
  const now = Date.now();
  const list = rateBuckets.get(slug) ?? [];
  while (list.length > 0 && now - list[0] > 60_000) list.shift();
  if (list.length >= maxPerMin) {
    rateBuckets.set(slug, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(slug, list);
  return true;
}

function extractBearer(req: Request): string | null {
  const header = req.header("authorization") ?? "";
  if (header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    return token.length > 0 ? token : null;
  }
  const apiKey = req.header("x-api-key") ?? "";
  return apiKey.trim().length > 0 ? apiKey.trim() : null;
}

function getSlugParam(req: Request): string {
  const raw = req.params.slug;
  return Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
}

function isCorsPath(pathname: string): boolean {
  return (
    pathname.startsWith("/.well-known/") ||
    pathname.startsWith("/mcp/") ||
    pathname === "/oauth/register" ||
    pathname === "/oauth/token" ||
    pathname === "/oauth/revoke"
  );
}

export function startHubServer(options?: {
  portOverride?: number;
  effectiveProxy?: EffectiveProxy;
}): void {
  const initialConfig = loadConfig();
  const host = initialConfig.host;
  const port = options?.portOverride ?? initialConfig.port;
  const effectiveProxy = options?.effectiveProxy ?? resolveEffectiveProxySync(initialConfig);

  const app = express();
  app.disable("x-powered-by");
  app.use(express.urlencoded({ extended: false, limit: "256kb" }));
  app.use(express.json({ limit: "2mb" }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isCorsPath(req.path)) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, X-API-Key, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id"
      );
      res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", service: "mcpx-hub" });
  });

  registerOAuthRoutes(app);

  app.post("/mcp/:slug", async (req: Request, res: Response) => {
    const slug = getSlugParam(req);
    const config = loadConfig();
    const registry = loadRegistry();
    const project = registry.projects[slug];
    const token = extractBearer(req);
    const authRequired = isAuthRequired(config);

    if (!project) {
      const baseUrl = getBaseUrl(config.publicUrl, config.host, config.port);
      const metaPath = SLUG_RE.test(slug)
        ? `/.well-known/oauth-protected-resource/mcp/${slug}`
        : "/.well-known/oauth-protected-resource";
      res.setHeader("WWW-Authenticate", `Bearer realm="mcpx", resource_metadata="${baseUrl}${metaPath}"`);
      logAudit(slug || "unknown", "auth", "denied", { reason: "unknown_slug" });
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    if (authRequired) {
      const staticOk = Boolean(token && verifyProjectToken(project, token));
      const globalKeyOk = Boolean(token && verifyGlobalApiKey(config, token));
      const oauthRes = token
        ? verifyOAuthAccessTokenDetailed(token, slug, project.tokenHash)
        : { ok: false as const, reason: "not_oauth" as const };

      if (!token || (!staticOk && !globalKeyOk && !oauthRes.ok)) {
        const baseUrl = getBaseUrl(config.publicUrl, config.host, config.port);
        const metaPath = SLUG_RE.test(slug)
          ? `/.well-known/oauth-protected-resource/mcp/${slug}`
          : "/.well-known/oauth-protected-resource";
        res.setHeader("WWW-Authenticate", `Bearer realm="mcpx", resource_metadata="${baseUrl}${metaPath}"`);
        const reason = !token
          ? "missing_token"
          : !oauthRes.ok && oauthRes.reason !== "not_oauth"
            ? oauthRes.reason
            : "invalid_token";
        logAudit(slug, "auth", "denied", { reason });
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
    }

    const activeState = isProjectActive(project);
    if (!activeState.active) {
      logAudit(slug, "auth", "denied", { reason: activeState.reason });
      res.status(403).json({ error: `Project access disabled (${activeState.reason})` });
      return;
    }

    if (!checkRateLimit(slug, config.rateLimitPerMin)) {
      logAudit(slug, "rate_limit", "denied");
      res.status(429).json({ error: "Too many requests" });
      return;
    }

    let server;
    try {
      if (project.kind === "gsc") {
        server = createGscMcpServer(project);
      } else {
        server = createProjectMcpServer(project);
        const linkedGscTargets = (project.linkedGsc ?? [])
          .map((gscSlug) => registry.projects[gscSlug])
          .filter(
            (entry): entry is ProjectEntry =>
              Boolean(entry && entry.kind === "gsc" && entry.gsc && isProjectActive(entry).active)
          );
        if (linkedGscTargets.length > 0) {
          registerGscTools(server, linkedGscTargets, project.slug);
        }
      }
    } catch (err) {
      console.error(`[${slug}] MCP init error:`, err);
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error(`[${slug}] MCP error:`, err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed. Use POST for stateless Streamable HTTP MCP." },
      id: null,
    });
  };

  app.get("/mcp/:slug", methodNotAllowed);
  app.delete("/mcp/:slug", methodNotAllowed);

  const httpServer = app.listen(port, host, () => {
    const cfg = loadConfig();
    const reg = loadRegistry();
    const activeProjects = Object.values(reg.projects).filter((p) => isProjectActive(p).active);
    const authOn = isAuthRequired(cfg);
    console.log("");
    console.log(renderHeader("mcpx hub", `http://${host}:${port}`));
    console.log(`  ${ui.key("Mode", 17)} ${ui.cyan(cfg.mode)}`);
    if (cfg.publicUrl) console.log(`  ${ui.key("Public base URL", 17)} ${ui.green(cfg.publicUrl)}`);
    console.log(`  ${ui.key("Outbound proxy", 17)} ${formatProxySummary(effectiveProxy)}`);
    console.log(
      `  ${ui.key("Authentication", 17)} ${
        authOn
          ? ui.green("enabled (Bearer / API Key + OAuth 2.1 PKCE S256)")
          : ui.red("DISABLED (WARNING: local only!)")
      }`
    );
    console.log(`  ${ui.key("Active endpoints", 17)} ${ui.bold(String(activeProjects.length))}`);
    for (const p of activeProjects) {
      const extra = p.linkedGsc && p.linkedGsc.length > 0 ? ui.dim(` +gsc:[${p.linkedGsc.join(", ")}]`) : "";
      console.log(`    ${ui.green("\u25cf")} ${ui.boldCyan(p.slug)} ${ui.dim(`(${p.profile})`)}${extra} ${ui.dim("->")} ${getEndpointUrl(cfg, p.slug)}`);
    }
    console.log(`\n${ui.dim("Press Ctrl+C to stop.")}\n`);
  });

  const shutdown = () => {
    console.log("\nShutting down mcpx Hub...");
    httpServer.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
