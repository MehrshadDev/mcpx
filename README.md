# mcpx (`@mehrh/mcpx`)

> **SECURITY WARNING:** When running `mcpx` with **Tailscale Funnel** (or any public reverse proxy), your configured MCP endpoints become reachable from the public internet. Depending on each project's granted permissions (`read`, `write`, `exec`), authenticated clients can read/edit project files and run allowlisted commands.
>
> - **Authentication is enabled by default** (`Bearer Token` / `X-API-Key` + OAuth 2.1 DCR with PKCE S256). `mcpx up` refuses to open Tailscale Funnel if authentication is disabled.
> - **Never share or commit Bearer tokens**, `~/.mcpx/config.json`, `~/.mcpx/registry.json`, `~/.mcpx/oauth.json`, or files inside `~/.mcpx/secrets/`.
> - If a token is leaked, immediately run `mcpx rotate <slug>` (or `mcpx pause <slug>` / `mcpx down`).
> - Grant minimal permissions (`--perms read` or `--perms read,write`) whenever `exec` is not needed, and use `--ttl <hours>` for temporary access.

Multi-project Remote MCP Hub CLI for **Windows**, **Linux**, and **WSL 2** with:

- Stateless Streamable HTTP MCP endpoints (`/mcp/<slug>`)
- Optional **Tailscale Funnel** HTTPS exposure (`tailscale`, `local`, or `custom` mode — **never auto-installed**)
- Transparent outbound proxy configuration (`none`, `auto`, or explicit `http://host:port`) that respects system `HTTP_PROXY` / `HTTPS_PROXY`
- Per-project Bearer tokens (SHA-256 hashed, verified with `timingSafeEqual`) + OAuth 2.1 (DCR + PKCE S256)
- Sandboxed file access, allowlisted terminal execution (`shell: false`), and optional Google Search Console integration

---

## Requirements

- **Node.js >= 20**
- Optional: **Tailscale** (only if you want public HTTPS exposure via `mode: "tailscale"`)

---

## Installation

```bash
npm install -g @mehrh/mcpx
```

> `mcpx` has **no `postinstall` script** and never downloads or installs Tailscale automatically.

All user configuration, registry entries, OAuth records, logs, and secrets are stored outside the package directory in:

```text
~/.mcpx/
├── config.json
├── registry.json
├── oauth.json
├── secrets/
├── logs/audit.jsonl
└── .trash/
```

Set `MCPX_HOME` if you want to override this location.

On Linux and WSL 2, `~/.mcpx/` and `~/.mcpx/secrets/` are set to `0700` and secret/config files to `0600`. On Windows, ACL hardening is applied via `icacls` on a best-effort basis without failing startup.

---

## Windows + WSL 2 Model

You only need **one `mcpx` Hub per machine**:

- **Windows + WSL 2 users:** Install `@mehrh/mcpx` globally **once on Windows**. Do **not** install a second copy inside WSL. Register WSL projects from Windows using `--wsl <distro>:/absolute/linux/path` (for example, `mcpx add --wsl Ubuntu:/home/user/my-app`).
- **Linux-only users (or standalone WSL 2):** Install `@mehrh/mcpx` globally inside that Linux environment and run `mcpx add .` directly.
- **Note on WSL PATH shim collision:** Because WSL appends Windows `PATH` entries by default, a Windows-global `mcpx` shim may be visible inside a WSL shell. When managing WSL-hosted projects from Windows, run `mcpx` in PowerShell/CMD (or check `which mcpx` in WSL to verify which Node runtime you are invoking). `mcpx` also detects both `tailscale` and `tailscale.exe` automatically in WSL 2.

---

## Quick Start

### 1. Initialize hub config

```bash
mcpx init
```

The interactive setup wizard lets you:
- Choose an exposure mode: `tailscale` (default, optional), `local`, or `custom`
- Choose a local port (default `8787`) and Funnel port (`443`, `8443`, or `10000`)
- Test direct outbound connectivity from Node (and suggest proxy options if it times out)
- Check whether Tailscale is installed/logged in (displays manual install/login commands and only runs them if you explicitly confirm `y/N`)

Non-interactive example:

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
```

### 2. Run diagnostics

```bash
mcpx doctor
```

`mcpx doctor` checks:
1. Node.js version, platform/WSL 2 detection, and `MCPX_HOME`
2. `config.json`, `registry.json`, endpoint authentication, and `secrets/` permissions
3. **Node/mcpx outbound HTTPS connectivity** (independently of `tailscaled`)
4. **Tailscale CLI & `tailscaled` state** (including `tailscale.exe` detection on WSL 2)
5. Local Hub `/health` endpoint

### 3. Register a project

```bash
# Current folder (Windows or Linux)
mcpx add .

# Custom slug and restricted permissions
mcpx add ./my-app --name my-app --perms read,write

# WSL project managed from a Windows Hub
mcpx add --wsl Ubuntu:/home/user/projects/my-app --name my-app

# Temporary 4-hour access
mcpx add . --name temp-review --perms read --ttl 4
```

Save the printed Bearer Token — only its SHA-256 hash is stored.

### 4. Start the Hub

```bash
# Start Hub (and enable Tailscale Funnel if mode is "tailscale")
mcpx up

# Start local Hub only (without touching Tailscale)
mcpx start

# Disable Tailscale Funnel exposure
mcpx down
```

---

## Exposure Modes

Configured via `mode` in `~/.mcpx/config.json` (or `mcpx config --mode <mode>`):

| Mode | Description | Auth default |
| --- | --- | --- |
| `tailscale` | Default. Exposes local Hub via optional Tailscale Funnel HTTPS (`443`, `8443`, or `10000`). | **Required (ON)** |
| `local` | Binds to `127.0.0.1` only. No Tailscale required. | ON (configurable) |
| `custom` | Use behind your own reverse proxy (Nginx, Caddy, Cloudflare Tunnel, etc.) with `publicUrl`. | **Required (ON)** |

---

## Outbound Proxy Configuration

By default, `proxy` is `"none"` (direct connection), while still respecting standard system environment variables (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`).

| Config value | Behavior |
| --- | --- |
| `"none"` *(default)* | Direct connection; uses system `HTTPS_PROXY`/`HTTP_PROXY` if set. |
| `"http://127.0.0.1:PORT"` | Explicit HTTP proxy URL (supports optional Basic auth credentials, masked in logs). |
| `"auto"` | Only when explicitly enabled: probes common local proxy ports (`10808`, `7890`, `2080`) on `127.0.0.1`. Falls back to system env or direct. |

Examples:

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

At startup, `mcpx` logs the resolved outbound proxy source (`direct`, `from system env`, `from config`, or `auto-detected`).

See [config.example.json](./config.example.json) for a full template.

---

## Common Commands

```text
mcpx init          Interactive setup wizard (~/.mcpx/config.json)
mcpx doctor        Check config, permissions, Node network, Tailscale, and Hub health
mcpx add [dir]     Register a project folder
mcpx list [--json] List registered endpoints (no raw tokens)
mcpx pause <slug>  Temporarily block an endpoint (HTTP 403)
mcpx resume <slug> Re-enable a paused endpoint
mcpx rotate <slug> Rotate an endpoint's Bearer Token
mcpx remove <slug> Unregister an endpoint
mcpx config        View or update hub settings
mcpx status        Show mode, proxy, Tailscale state, and endpoint count
mcpx up            Start Hub (and Tailscale Funnel when mode=tailscale)
mcpx down          Disable Tailscale Funnel
mcpx start         Start local Hub only
mcpx logs [slug]   Show recent audit log entries
mcpx help [cmd]    Show full CLI reference
```

### Google Search Console (Optional)

```bash
mcpx gsc-add -n gsc-mysite -s sc-domain:example.com -k /path/to/service-account.json
mcpx gsc-test gsc-mysite
mcpx gsc-link my-app gsc-mysite
mcpx gsc-unlink my-app gsc-mysite
```

Service account JSON keys are copied into `~/.mcpx/secrets/` with restricted file permissions.

---

## License

MIT © mehrh
