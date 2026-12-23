<div align="center">

<img src="./docs/assets/banner.jpg" alt="mcpx banner" width="100%" />

# mcpx

**Multi-project Remote MCP Hub CLI for Windows, Linux, and WSL 2**

[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20WSL%202-3b82f6.svg)](#windows--wsl-2)

**[English](./README.md)** · **[فارسی](./docs/README.fa.md)**

</div>

---

> [!WARNING]
> **Security Notice:** When running `mcpx` with **Tailscale Funnel** or a public reverse proxy, your MCP endpoints become reachable from the internet. Depending on each project's granted permissions (`read`, `write`, `exec`), authenticated clients can access files and execute allowlisted commands.
>
> - **Authentication is ON by default** (`Bearer Token` / `X-API-Key` + OAuth 2.1 PKCE S256). `mcpx up` refuses to open Tailscale Funnel when auth is disabled.
> - **Never commit or share** tokens, `~/.mcpx/config.json`, `~/.mcpx/registry.json`, `~/.mcpx/oauth.json`, or files inside `~/.mcpx/secrets/`.
> - If a token leaks, run `mcpx rotate <slug>`, `mcpx pause <slug>`, or `mcpx down`.

---

## Install

```bash
npm install -g @mehrh/mcpx
```

Requires **Node.js `>= 20.0.0`**. No `postinstall` script — Tailscale is **never** installed automatically.

All user data stays outside the package in `~/.mcpx/` (override with `MCPX_HOME`):

```text
~/.mcpx/
├── config.json       # Hub mode, port, proxy, auth, Tailscale, GSC endpoints
├── registry.json     # Registered endpoints & SHA-256 token hashes
├── oauth.json        # OAuth 2.1 clients & token hashes
├── secrets/          # Optional Google Search Console JSON keys
├── logs/audit.jsonl  # Structured audit log
└── .trash/           # Soft-deleted files moved by delete_file
```

On **Linux / WSL 2**, `~/.mcpx/` and `~/.mcpx/secrets/` use `0700` and config/secret files use `0600`. On **Windows**, `icacls` ACL hardening runs best-effort without throwing errors.

---

## Quick Start

```bash
# 1. One-time hub setup (mode, port, proxy check, optional Tailscale check)
mcpx init

# 2. Check config, Node outbound HTTPS, Tailscale, and local Hub health
mcpx doctor

# 3. Register a project folder (prints your endpoint URL + one-time Bearer Token)
mcpx add .

# 4. Start the Hub (and enable Funnel if mode is "tailscale")
mcpx up
```

Or run locally without Tailscale:

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
mcpx start
```

Health check:

```bash
curl http://127.0.0.1:8787/health
# {"status":"ok","service":"mcpx-hub"}
```

---

## Architecture

```mermaid
flowchart LR
    Client["MCP Client"] -->|HTTPS + Bearer / OAuth 2.1| Edge["Tailscale Funnel / Reverse Proxy<br/>(Optional)"]
    Edge -->|127.0.0.1:8787| Hub["mcpx Hub<br/>(Express + MCP SDK)"]
    Hub --> Auth["Auth & Rate Limit<br/>(SHA-256 + timingSafeEqual)"]
    Auth --> P1["/mcp/my-app<br/>(Files + Terminal)"]
    Auth --> P2["/mcp/wsl-app<br/>(WSL + optional Sail)"]
    Auth --> GSC["/mcp/gsc-site<br/>(Search Console API)"]
```

---

## Windows + WSL 2

You only need **one Hub per machine**:

- **Windows + WSL 2:** Install `@mehrh/mcpx` globally **once on Windows** (do not install a second copy inside WSL). Register WSL projects from Windows using `--wsl <distro>:/absolute/linux/path`.
- **Linux / Standalone WSL 2:** Install globally inside Linux and run `mcpx add .` directly.
- **PATH shim note:** WSL appends Windows `PATH` entries by default, so a Windows-global `mcpx` shim may appear inside WSL shells. Run `mcpx` from PowerShell/CMD when managing a Windows Hub (or check `which mcpx` inside WSL). Inside WSL 2, `mcpx` checks both `tailscale` and `tailscale.exe` automatically.

---

## Exposure Modes & Proxy

### Modes (`mode` in `~/.mcpx/config.json`)

| Mode | Description | Auth Default |
| --- | --- | --- |
| `tailscale` | Default. Optional Tailscale Funnel HTTPS (`443`, `8443`, or `10000`). | **Required (ON)** |
| `local` | Binds to `127.0.0.1` only. No Tailscale needed. | ON (configurable) |
| `custom` | Behind your own reverse proxy (Nginx, Caddy, Cloudflare Tunnel, etc.). | **Required (ON)** |

### Outbound Proxy (`proxy` in `~/.mcpx/config.json`)

| Value | Behavior |
| --- | --- |
| `"none"` *(default)* | Direct connection; respects system `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`. |
| `"http://127.0.0.1:PORT"` | Explicit HTTP proxy (credentials are masked in logs). |
| `"auto"` | Opt-in only: probes common local ports (`10808`, `7890`, `2080`), then falls back to env or direct. |

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

At startup, `mcpx` logs the resolved proxy source transparently. `mcpx doctor` tests Node outbound HTTPS separately from `tailscaled`.

---

## CLI Reference

| Command | Description |
| --- | --- |
| `mcpx init` | One-time interactive wizard for `~/.mcpx/config.json`, proxy, and optional Tailscale |
| `mcpx doctor` | Diagnose Node, config, secrets permissions, outbound HTTPS, Tailscale, and Hub health |
| `mcpx add [dir]` | Register a project (`-n/--name`, `-w/--wsl`, `-p/--profile`, `--perms`, `--no-sail`, `--ttl`) |
| `mcpx list [--json]` | List registered endpoints (no raw tokens) |
| `mcpx pause <slug>` | Temporarily block an endpoint (`403`) |
| `mcpx resume <slug>` | Re-enable a paused endpoint |
| `mcpx rotate <slug>` | Rotate an endpoint's Bearer Token and revoke the old one |
| `mcpx remove <slug>` | Unregister an endpoint |
| `mcpx config` | Update settings (`--port`, `--mode`, `--public-url`, `--proxy`, `--funnel-port`) |
| `mcpx status` | Show mode, proxy status, Tailscale state, public URL, and endpoint count |
| `mcpx up` | Start Hub (and enable Funnel when `mode` is `tailscale`) |
| `mcpx down` | Disable Tailscale Funnel exposure |
| `mcpx start` | Start local HTTP Hub only |
| `mcpx logs [slug] [-n <count>]` | View recent audit log entries |
| `mcpx help [command]` | Show full CLI guide or flags for a specific command |

---

## Security Model

- **Auth:** `Authorization: Bearer <token>` or `X-API-Key`, SHA-256 hashed + `timingSafeEqual`, plus OAuth 2.1 (DCR + PKCE `S256`).
- **Sandbox:** Blocks drive/filesystem roots, WSL `/`, `MCPX_HOME`, package directory, absolute paths, `..`, null bytes, symlink escapes, `.git/`, `.env*` (except examples), SSH keys, and `.pem/.key/.pfx/.p12/.jks/.sqlite*`.
- **Safe Delete:** `delete_file` moves files into `~/.mcpx/.trash/`.
- **Terminal:** `shell: false`, `extendEnv: false`, strict allowlists, timeout cap (`1s`–`120s`), output cap (`24,000` chars).
- **Rate Limit & Audit:** Per-endpoint rate limit (`rateLimitPerMin`, default `120`) + JSONL audit log at `~/.mcpx/logs/audit.jsonl`.

---

## Optional: Google Search Console

```bash
mcpx gsc-add -n gsc-mysite -s sc-domain:example.com -k /path/to/service-account.json
mcpx gsc-test gsc-mysite
mcpx gsc-link my-app gsc-mysite
mcpx gsc-unlink my-app gsc-mysite
```

See [config.example.json](./config.example.json) for a clean configuration template.

---

## License

MIT © [mehrh](./LICENSE)
