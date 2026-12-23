import type { Express, Request, Response } from "express";
import { logAudit } from "../core/audit.js";
import {
  consumeAuthCode,
  consumePendingAuthRequest,
  createAuthCode,
  createPendingAuthRequest,
  findRefreshTokenRecord,
  getBaseUrl,
  getOAuthClient,
  getPendingAuthRequest,
  issueTokenPair,
  isValidRedirectUri,
  parseResourceSlug,
  registerOAuthClient,
  revokeOAuthToken,
  rotateRefreshTokenRecord,
  verifyClientSecret,
  verifyPkceS256,
  type PendingAuthRequest,
} from "../core/oauth.js";
import { loadConfig } from "../core/config.js";
import { PROFILES } from "../core/profiles.js";
import {
  isProjectActive,
  loadRegistry,
  verifyProjectToken,
  type ProjectEntry,
} from "../core/registry.js";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/i;
const registerHits: number[] = [];
const authPostHits: number[] = [];

function checkBucket(bucket: number[], limitPerMin: number): boolean {
  const now = Date.now();
  while (bucket.length > 0 && now - bucket[0] > 60_000) bucket.shift();
  if (bucket.length >= limitPerMin) return false;
  bucket.push(now);
  return true;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSlugParam(req: Request): string {
  const raw = req.params.slug;
  return Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
}

function strField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function setSecurityHeaders(res: Response): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function parseBasicCredentials(req: Request): { clientId: string; clientSecret: string } | null {
  const header = req.header("authorization") ?? "";
  if (!header.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx < 0) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

function formatPermissionLabel(perm: string, isGsc = false): string {
  if (perm === "read") return isGsc ? "Read analytics & index status" : "Read & search files";
  if (perm === "write") return isGsc ? "Submit sitemaps" : "Create & edit files";
  if (perm === "exec") return "Run allowlisted commands & tests";
  return perm;
}

function renderShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: radial-gradient(circle at top, #171e2d 0%, #0b0e14 62%);
      color: #edf1f7;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      line-height: 1.6;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: rgba(18, 23, 33, 0.94);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 20px;
      padding: 28px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.48);
    }
    .top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 18px;
    }
    .brand {
      font-size: 16px;
      font-weight: 700;
      letter-spacing: 0.4px;
      color: #f8fafc;
    }
    .badge {
      font-size: 11px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.14);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.28);
    }
    h1 { font-size: 20px; font-weight: 700; margin-bottom: 6px; }
    .sub { font-size: 13.5px; color: #9aa6ba; margin-bottom: 20px; }
    .sub strong { color: #e2e8f0; }
    .project-box {
      background: rgba(11, 14, 20, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.14);
      border-radius: 14px;
      padding: 14px 16px;
      margin-bottom: 18px;
    }
    .project-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .project-slug {
      font-family: ui-monospace, Consolas, monospace;
      font-size: 15px;
      font-weight: 700;
      color: #f1f5f9;
    }
    .project-meta {
      font-size: 12px;
      color: #94a3b8;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .pill {
      font-size: 11.5px;
      padding: 3px 9px;
      border-radius: 8px;
      background: rgba(99, 102, 241, 0.14);
      color: #c7d2fe;
      border: 1px solid rgba(99, 102, 241, 0.26);
    }
    .field { margin-bottom: 16px; }
    label {
      display: block;
      font-size: 13px;
      font-weight: 600;
      color: #cbd5e1;
      margin-bottom: 7px;
    }
    .input-wrap { position: relative; }
    input[type="text"], input[type="password"] {
      width: 100%;
      padding: 11px 14px;
      border-radius: 12px;
      border: 1px solid rgba(148, 163, 184, 0.22);
      background: #0b0f17;
      color: #f8fafc;
      font-size: 13.5px;
      font-family: ui-monospace, Consolas, monospace;
      outline: none;
      transition: border-color 0.15s ease;
    }
    input[type="password"], input.token-input { padding-right: 58px; }
    input:focus { border-color: #10b981; }
    .eye-btn {
      position: absolute;
      right: 10px;
      top: 50%;
      transform: translateY(-50%);
      background: transparent;
      border: none;
      color: #94a3b8;
      cursor: pointer;
      padding: 4px;
      font-size: 12px;
    }
    .eye-btn:hover { color: #e2e8f0; }
    .error {
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.34);
      color: #fca5a5;
      font-size: 13px;
      padding: 10px 13px;
      border-radius: 12px;
      margin-bottom: 16px;
    }
    .actions {
      display: flex;
      gap: 10px;
      margin-top: 8px;
    }
    button.btn {
      flex: 1;
      padding: 12px 16px;
      border-radius: 12px;
      font-size: 14px;
      font-weight: 700;
      font-family: inherit;
      cursor: pointer;
      border: none;
      transition: opacity 0.15s ease, transform 0.08s ease;
    }
    button.btn:active { transform: scale(0.99); }
    button.primary {
      background: #10b981;
      color: #052e1e;
    }
    button.primary:hover { opacity: 0.92; }
    button.ghost {
      flex: 0.65;
      background: rgba(148, 163, 184, 0.1);
      color: #cbd5e1;
      border: 1px solid rgba(148, 163, 184, 0.18);
    }
    button.ghost:hover { background: rgba(148, 163, 184, 0.16); }
    .hint {
      margin-top: 16px;
      font-size: 12px;
      color: #64748b;
      text-align: center;
    }
    .hint code {
      font-family: ui-monospace, Consolas, monospace;
      color: #94a3b8;
    }
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #10b981;
      margin-right: 8px;
    }
  </style>
</head>
<body>
  <main class="card">
    ${bodyHtml}
  </main>
</body>
</html>`;
}

function renderStatusPage(baseUrl: string): string {
  return renderShell(
    "mcpx Hub",
    `
    <div class="top">
      <div class="brand">mcpx Hub</div>
      <div class="badge">OAuth 2.1</div>
    </div>
    <h1><span class="dot"></span>Service is running</h1>
    <p class="sub">Configure your MCP client with your project-specific endpoint URL:</p>
    <div class="project-box">
      <div class="project-meta">${escapeHtml(baseUrl)}/mcp/&lt;project-slug&gt;</div>
    </div>
    <p class="hint">Rotate a project token in your terminal: <code>mcpx rotate &lt;slug&gt;</code></p>
    `
  );
}

function renderErrorPage(message: string): string {
  return renderShell(
    "Authorization Error - mcpx",
    `
    <div class="top">
      <div class="brand">mcpx Hub</div>
      <div class="badge">OAuth 2.1</div>
    </div>
    <h1>Unable to continue</h1>
    <div class="error" style="margin-top:14px">${escapeHtml(message)}</div>
    <p class="hint">Close this window and restart the connection from your MCP client.</p>
    `
  );
}

function renderConsentPage(
  pending: PendingAuthRequest,
  project: ProjectEntry | null,
  errorMessage?: string
): string {
  const runtimeLabel = (p: ProjectEntry) => {
    if (p.kind === "gsc") return "Search Console API";
    if (p.runtime === "wsl") return p.useSail ? "WSL + Sail" : "WSL";
    if (p.runtime === "linux") return "Linux";
    return "Windows";
  };

  const projectBlock = project
    ? `
    <div class="project-box">
      <div class="project-head">
        <span class="project-slug">${escapeHtml(project.slug)}</span>
        <span class="project-meta">${escapeHtml(runtimeLabel(project))}</span>
      </div>
      <div class="project-meta">${escapeHtml(project.kind === "gsc" && project.gsc ? project.gsc.siteUrl : PROFILES[project.profile].label)}</div>
      <div class="pills">
        ${project.permissions.map((p) => `<span class="pill">${escapeHtml(formatPermissionLabel(p, project.kind === "gsc"))}</span>`).join("")}
        ${(project.linkedGsc ?? []).map((g) => `<span class="pill">GSC: ${escapeHtml(g)}</span>`).join("")}
      </div>
    </div>
    `
    : `
    <div class="field">
      <label for="project_slug">Project slug</label>
      <input id="project_slug" name="project_slug" type="text" placeholder="my-project" autocomplete="off" required />
    </div>
    `;

  const errorBlock = errorMessage ? `<div class="error">${escapeHtml(errorMessage)}</div>` : "";

  return renderShell(
    "Authorize Project - mcpx",
    `
    <div class="top">
      <div class="brand">mcpx Hub</div>
      <div class="badge">OAuth 2.1</div>
    </div>
    <h1>Authorize project access</h1>
    <p class="sub"><strong>${escapeHtml(pending.clientName)}</strong> is requesting access to this project.</p>
    ${projectBlock}
    ${errorBlock}
    <form method="POST" action="/oauth/authorize" onsubmit="this.querySelector('button.primary').disabled=true;">
      <input type="hidden" name="req_id" value="${escapeHtml(pending.id)}" />
      <div class="field">
        <label for="project_token">Project Bearer Token</label>
        <div class="input-wrap">
          <input id="project_token" class="token-input" name="project_token" type="password" placeholder="mcpx_..." autocomplete="off" />
          <button type="button" class="eye-btn" onclick="var i=document.getElementById('project_token');var h=i.type==='password';i.type=h?'text':'password';this.textContent=h?'Hide':'Show';">Show</button>
        </div>
      </div>
      <div class="actions">
        <button class="btn primary" type="submit" name="decision" value="approve">Authorize</button>
        <button class="btn ghost" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
      </div>
    </form>
    <p class="hint">Access is only granted with the project's valid Bearer Token.</p>
    `
  );
}

export function registerOAuthRoutes(app: Express): void {
  app.get("/", (_req: Request, res: Response) => {
    const cfg = loadConfig();
    const baseUrl = getBaseUrl(cfg.publicUrl, cfg.host, cfg.port);
    setSecurityHeaders(res);
    res.type("html").send(renderStatusPage(baseUrl));
  });

  app.get("/.well-known/oauth-protected-resource", (_req: Request, res: Response) => {
    const cfg = loadConfig();
    const baseUrl = getBaseUrl(cfg.publicUrl, cfg.host, cfg.port);
    res.json({
      resource: baseUrl,
      authorization_servers: [baseUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp"],
    });
  });

  app.get("/.well-known/oauth-protected-resource/mcp/:slug", (req: Request, res: Response) => {
    const slug = getSlugParam(req).toLowerCase();
    if (!SLUG_RE.test(slug)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const cfg = loadConfig();
    const baseUrl = getBaseUrl(cfg.publicUrl, cfg.host, cfg.port);
    res.json({
      resource: `${baseUrl}/mcp/${slug}`,
      authorization_servers: [baseUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp"],
    });
  });

  const sendAuthServerMeta = (_req: Request, res: Response) => {
    const cfg = loadConfig();
    const baseUrl = getBaseUrl(cfg.publicUrl, cfg.host, cfg.port);
    res.json({
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      revocation_endpoint: `${baseUrl}/oauth/revoke`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["mcp"],
    });
  };

  app.get("/.well-known/oauth-authorization-server", sendAuthServerMeta);
  app.get("/.well-known/openid-configuration", sendAuthServerMeta);

  app.post("/oauth/register", (req: Request, res: Response) => {
    if (!checkBucket(registerHits, 20)) {
      res.status(429).json({ error: "too_many_requests" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    const redirectUris = rawUris.filter((u): u is string => typeof u === "string" && isValidRedirectUri(u));

    if (redirectUris.length === 0 || redirectUris.length !== rawUris.length) {
      res.status(400).json({
        error: "invalid_redirect_uri",
        error_description: "redirect_uris must be a non-empty array of valid https (or localhost http) URLs.",
      });
      return;
    }

    const { client, clientSecret } = registerOAuthClient({
      clientName: typeof body.client_name === "string" ? body.client_name : undefined,
      redirectUris,
      tokenEndpointAuthMethod:
        typeof body.token_endpoint_auth_method === "string"
          ? body.token_endpoint_auth_method
          : undefined,
    });

    logAudit("oauth", "register", "ok", { clientId: client.clientId, clientName: client.clientName });

    const payload: Record<string, unknown> = {
      client_id: client.clientId,
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: client.tokenEndpointAuthMethod,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
    };
    if (clientSecret) {
      payload.client_secret = clientSecret;
      payload.client_secret_expires_at = 0;
    }
    res.status(201).json(payload);
  });

  app.get("/oauth/authorize", (req: Request, res: Response) => {
    setSecurityHeaders(res);
    const responseType = strField(req.query.response_type);
    const clientId = strField(req.query.client_id);
    const redirectUri = strField(req.query.redirect_uri);
    const state = strField(req.query.state) || null;
    const scope = strField(req.query.scope) || "mcp";
    const codeChallenge = strField(req.query.code_challenge) || null;
    const codeChallengeMethod = strField(req.query.code_challenge_method) || null;
    const resource = strField(req.query.resource) || null;

    if (responseType !== "code") {
      res.status(400).type("html").send(renderErrorPage("Unsupported response_type."));
      return;
    }

    const client = getOAuthClient(clientId);
    if (!client) {
      res.status(400).type("html").send(renderErrorPage("Invalid client_id."));
      return;
    }

    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      res.status(400).type("html").send(renderErrorPage("redirect_uri does not match registered client."));
      return;
    }

    if (codeChallenge && codeChallengeMethod !== "S256") {
      res.status(400).type("html").send(renderErrorPage("Only S256 PKCE method is supported."));
      return;
    }

    if (!codeChallenge && client.tokenEndpointAuthMethod === "none") {
      res.status(400).type("html").send(renderErrorPage("PKCE (S256) is required for public clients."));
      return;
    }

    const cfg = loadConfig();
    const reg = loadRegistry();
    const baseUrl = getBaseUrl(cfg.publicUrl, cfg.host, cfg.port);
    const resourceSlug = parseResourceSlug(resource, baseUrl);
    const project = resourceSlug ? (reg.projects[resourceSlug] ?? null) : null;

    if (resourceSlug && (!project || !isProjectActive(project).active)) {
      res.status(404).type("html").send(renderErrorPage("Requested project was not found or is disabled."));
      return;
    }

    const pending = createPendingAuthRequest({
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      state,
      scope,
      codeChallenge,
      codeChallengeMethod,
      lockedSlug: project ? project.slug : null,
    });

    res.status(200).type("html").send(renderConsentPage(pending, project));
  });

  app.post("/oauth/authorize", (req: Request, res: Response) => {
    setSecurityHeaders(res);
    if (!checkBucket(authPostHits, 15)) {
      res.status(429).type("html").send(renderErrorPage("Too many attempts. Please try again in a minute."));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const reqId = strField(body.req_id);
    const decision = strField(body.decision);
    const pending = getPendingAuthRequest(reqId);

    if (!pending) {
      res.status(400).type("html").send(renderErrorPage("Authorization session expired. Restart the flow from your client."));
      return;
    }

    if (decision === "deny") {
      consumePendingAuthRequest(reqId);
      const denyUrl = new URL(pending.redirectUri);
      denyUrl.searchParams.set("error", "access_denied");
      if (pending.state) denyUrl.searchParams.set("state", pending.state);
      logAudit(pending.lockedSlug ?? "oauth", "authorize", "denied", { reason: "user_denied" });
      res.redirect(302, denyUrl.toString());
      return;
    }

    const reg = loadRegistry();
    const slug = (pending.lockedSlug ?? strField(body.project_slug)).toLowerCase();
    const projectToken = strField(body.project_token);
    const project = SLUG_RE.test(slug) ? (reg.projects[slug] ?? null) : null;
    const lockedProject = pending.lockedSlug ? (reg.projects[pending.lockedSlug] ?? null) : null;

    if (!project || !isProjectActive(project).active || !projectToken || !verifyProjectToken(project, projectToken)) {
      logAudit(slug || "oauth", "authorize", "denied", { reason: "invalid_project_token" });
      const msg = pending.lockedSlug
        ? "Invalid Bearer Token for this project."
        : "Invalid project slug or Bearer Token.";
      res.status(401).type("html").send(renderConsentPage(pending, lockedProject, msg));
      return;
    }

    consumePendingAuthRequest(reqId);
    const code = createAuthCode({
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      slug: project.slug,
      boundTokenHash: project.tokenHash,
      scope: pending.scope,
      codeChallenge: pending.codeChallenge,
      codeChallengeMethod: pending.codeChallengeMethod,
    });

    logAudit(project.slug, "authorize", "ok", { clientId: pending.clientId });

    const okUrl = new URL(pending.redirectUri);
    okUrl.searchParams.set("code", code);
    if (pending.state) okUrl.searchParams.set("state", pending.state);
    res.redirect(302, okUrl.toString());
  });

  app.post("/oauth/token", (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");

    const body = (req.body ?? {}) as Record<string, unknown>;
    const basic = parseBasicCredentials(req);
    const clientId = basic?.clientId ?? strField(body.client_id);
    const clientSecret = basic?.clientSecret ?? (strField(body.client_secret) || null);
    const grantType = strField(body.grant_type);

    const client = getOAuthClient(clientId);
    if (!client || !verifyClientSecret(client, clientSecret)) {
      res.status(401).json({ error: "invalid_client" });
      return;
    }

    if (grantType === "authorization_code") {
      const code = strField(body.code);
      const redirectUri = strField(body.redirect_uri);
      const codeVerifier = strField(body.code_verifier);
      const record = consumeAuthCode(code);

      if (!record || record.clientId !== client.clientId || record.redirectUri !== redirectUri) {
        res.status(400).json({ error: "invalid_grant" });
        return;
      }

      if (record.codeChallenge) {
        if (record.codeChallengeMethod !== "S256" || !verifyPkceS256(codeVerifier, record.codeChallenge)) {
          res.status(400).json({ error: "invalid_grant", error_description: "PKCE verification failed." });
          return;
        }
      }

      const reg = loadRegistry();
      const project = reg.projects[record.slug];
      if (!project || !isProjectActive(project).active || project.tokenHash !== record.boundTokenHash) {
        res.status(400).json({ error: "invalid_grant", error_description: "Project unavailable or token rotated." });
        return;
      }

      const pair = issueTokenPair({
        clientId: client.clientId,
        slug: record.slug,
        boundTokenHash: project.tokenHash,
        scope: record.scope,
      });

      logAudit(record.slug, "oauth_token", "ok", { grantType, clientId: client.clientId });
      res.json({
        access_token: pair.accessToken,
        token_type: "Bearer",
        expires_in: pair.expiresIn,
        refresh_token: pair.refreshToken,
        scope: pair.scope,
      });
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = strField(body.refresh_token);
      const oldRec = findRefreshTokenRecord(refreshToken, client.clientId);
      if (!oldRec) {
        res.status(400).json({ error: "invalid_grant" });
        return;
      }

      const reg = loadRegistry();
      const project = reg.projects[oldRec.slug];
      if (!project || !isProjectActive(project).active || project.tokenHash !== oldRec.boundTokenHash) {
        res.status(400).json({ error: "invalid_grant", error_description: "Project unavailable or token rotated." });
        return;
      }

      const pair = rotateRefreshTokenRecord(oldRec, project.tokenHash);
      logAudit(oldRec.slug, "oauth_token", "ok", { grantType, clientId: client.clientId });
      res.json({
        access_token: pair.accessToken,
        token_type: "Bearer",
        expires_in: pair.expiresIn,
        refresh_token: pair.refreshToken,
        scope: pair.scope,
      });
      return;
    }

    res.status(400).json({ error: "unsupported_grant_type" });
  });

  app.post("/oauth/revoke", (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = strField(body.token);
    if (token) revokeOAuthToken(token);
    res.status(200).json({});
  });
}