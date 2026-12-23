<div align="center">

<img src="./docs/assets/banner.jpg" alt="mcpx banner" width="560" />

# mcpx

**Turn your local projects into remote MCP endpoints for Gemini, ChatGPT, and Claude**

[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20WSL%202-3b82f6.svg)](#windows--wsl-2)

**[English](./README.md)** · **[فارسی](./docs/README.fa.md)**

</div>

---

Coding agents like **Antigravity**, **Codex**, and **Claude Code** are great for building projects — until you hit their strict usage limits on free and even Pro plans.

**`mcpx`** lets you expose your local projects (Laravel, React, WordPress, Node, Python, WSL + Sail) as secure, remote **MCP endpoints** over **Tailscale Funnel**, then connect them directly to **Gemini**, **ChatGPT**, **Claude**, or any MCP-compatible AI chat. You keep reading, editing, searching files, checking git diffs, and running allowlisted tests/commands right inside your normal AI chat — with far more headroom.

> Because cloud AI chats like Gemini, ChatGPT, and Claude need a public HTTPS URL to reach your computer, **Tailscale Funnel** is the primary way `mcpx` works (with `local` / `custom` reverse-proxy modes available only as advanced options).

---

## Requirements

- **Node.js** `>= 20.0.0`
- **[Tailscale](https://tailscale.com/download)** — required to expose your local MCP endpoints over HTTPS to Gemini, ChatGPT, and Claude *(not auto-installed; `local` and `custom` reverse-proxy modes are available for advanced setups)*

## Installation

```bash
npm install -g @mehrh/mcpx
```

There is no `postinstall` script — Tailscale is never downloaded or installed automatically.

All configuration and runtime files live outside the package in `~/.mcpx/` (override with `MCPX_HOME`):

```text
~/.mcpx/
├── config.json       # Hub mode, port, proxy, auth, Tailscale, GSC endpoints
├── registry.json     # Registered projects & SHA-256 token hashes
├── oauth.json        # OAuth 2.1 clients & token hashes
├── secrets/          # Optional Google Search Console JSON keys
├── logs/audit.jsonl  # Audit log
└── .trash/           # Soft-deleted files moved by delete_file
```

On Linux and WSL 2, `~/.mcpx/` and `~/.mcpx/secrets/` are set to `0700` and config/secret files to `0600`. On Windows, ACL hardening is applied via `icacls` on a best-effort basis without failing startup.

---

## Quick Start

### 1. Run one-time setup

```bash
mcpx init
```

The wizard creates `~/.mcpx/config.json`: lets you pick an exposure mode (`tailscale`, `local`, or `custom`), sets the port, tests outbound connectivity, and checks whether Tailscale is installed and signed in (showing the manual command and running it only if you confirm `y/N`).

Non-interactive alternative:

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
```

### 2. Verify your environment

```bash
mcpx doctor
```

Checks Node.js, config and registry validity, `secrets/` permissions, **Node/mcpx outbound HTTPS connectivity** (independently of `tailscaled`), Tailscale status, and local Hub `/health`.

### 3. Register a project

```bash
# Inside a project folder (Windows or Linux)
mcpx add .

# With custom slug and limited permissions
mcpx add ./my-app --name my-app --perms read,write

# WSL project managed from Windows
mcpx add --wsl Ubuntu:/home/user/projects/my-app --name my-app

# Temporary read-only access for 4 hours
mcpx add . --name temp-review --perms read --ttl 4
```

Save the printed **Bearer Token** immediately — only its SHA-256 hash is stored.

### 4. Start the Hub

```bash
# Start Hub (and enable Tailscale Funnel when mode is "tailscale")
mcpx up

# Start local Hub only (without touching Tailscale)
mcpx start

# Close Tailscale Funnel exposure
mcpx down
```

### 5. Connect to Gemini, ChatGPT, or Claude

Add the endpoint URL printed by `mcpx add` (or `mcpx list`) as a remote MCP connector in your AI chat:

- **Endpoint:** `https://<your-tailnet-host>/mcp/<slug>`
- **Authentication:** `Authorization: Bearer <token>`, `X-API-Key: <token>`, or OAuth 2.1 (DCR + PKCE `S256`)

Once connected, your chat can read/edit project files, search code, inspect `git diff`, and run allowlisted tests/commands (such as `php artisan test`, `npm test`, or `pytest`).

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

One `mcpx` Hub per machine is enough:

- **Windows + WSL 2:** Install `@mehrh/mcpx` globally **once on Windows**. Do not install a second copy inside WSL. Register WSL projects from Windows with `--wsl <distro>:/absolute/linux/path`.
- **Linux / Standalone WSL 2:** Install globally inside Linux and run `mcpx add .` directly.
- **PATH shim note:** WSL appends Windows `PATH` entries by default, so a Windows-global `mcpx` shim may be visible inside WSL shells. Run `mcpx` from PowerShell or CMD when managing a Windows Hub (or check `which mcpx` in WSL). Inside WSL 2, `mcpx` detects both `tailscale` and `tailscale.exe` automatically.

---

## Exposure Modes

Configure `mode` in `~/.mcpx/config.json` or with `mcpx config --mode <mode>`:

| Mode | Behavior | Auth Default |
| --- | --- | --- |
| `tailscale` | Default. Exposes your Hub over public HTTPS via Tailscale Funnel (`443`, `8443`, or `10000`). | Required (ON) |
| `local` | Binds to `127.0.0.1` only (for local debugging). | ON (configurable) |
| `custom` | Advanced: behind your own reverse proxy (Nginx, Caddy, Cloudflare Tunnel, etc.). | Required (ON) |

---

## Outbound Proxy

By default, `proxy` is `"none"` (direct connection), while respecting system `HTTPS_PROXY`, `HTTP_PROXY`, and `ALL_PROXY` environment variables.

| Value | Behavior |
| --- | --- |
| `"none"` *(default)* | Direct connection; respects system proxy environment variables if set. |
| `"http://127.0.0.1:PORT"` | Explicit HTTP proxy (credentials are masked in logs). |
| `"auto"` | Opt-in only: probes common local ports (`10808`, `7890`, `2080`), then falls back to env or direct. |

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

At startup, `mcpx` logs the resolved proxy source transparently (`direct`, `from system env`, `from config`, or `auto-detected`). `mcpx doctor` tests Node outbound HTTPS separately from `tailscaled`.

---

## CLI Reference

| Command | Description |
| --- | --- |
| `mcpx init` | One-time interactive wizard for `~/.mcpx/config.json`, proxy, and Tailscale check |
| `mcpx doctor` | Check Node, config, secrets permissions, outbound HTTPS, Tailscale, and Hub health |
| `mcpx add [dir]` | Register a project (`-n`, `-w`, `-p`, `--perms`, `--no-sail`, `--ttl`) |
| `mcpx list [--json]` | List registered endpoints (without raw tokens) |
| `mcpx pause <slug>` | Temporarily block an endpoint (`403`) |
| `mcpx resume <slug>` | Re-enable a paused endpoint |
| `mcpx rotate <slug>` | Generate a new Bearer Token and revoke the old one |
| `mcpx remove <slug>` | Unregister an endpoint from `registry.json` |
| `mcpx config` | Update settings (`--port`, `--mode`, `--public-url`, `--proxy`, `--funnel-port`) |
| `mcpx status` | Show mode, proxy status, Tailscale state, public URL, and endpoint count |
| `mcpx up` | Start Hub (and enable Funnel when `mode` is `tailscale`) |
| `mcpx down` | Disable Tailscale Funnel exposure |
| `mcpx start` | Start local HTTP Hub only (without touching Tailscale) |
| `mcpx logs [slug] [-n <count>]` | View recent audit log entries |
| `mcpx help [command]` | Show concise command reference or flags for a specific command |

---

## Google Search Console (Optional)

Attach a Google Service Account JSON key to query analytics, inspect URLs, or manage sitemaps:

```bash
mcpx gsc-add -n gsc-mysite -s sc-domain:example.com -k /path/to/service-account.json
mcpx gsc-test gsc-mysite

# Optional: combine GSC tools into an existing project endpoint
mcpx gsc-link my-app gsc-mysite
mcpx gsc-unlink my-app gsc-mysite
```

Key files are copied into `~/.mcpx/secrets/` with restricted permissions, so you can safely delete the original download copy.

---

## Security

When exposing `mcpx` over Tailscale Funnel or a public reverse proxy, authenticated clients can read/edit project files and run allowlisted commands based on each endpoint's granted permissions:

- **Authentication on by default:** `mcpx up` refuses to expose Tailscale Funnel if authentication is disabled. Tokens are hashed with SHA-256 and verified using `timingSafeEqual`. OAuth 2.1 (DCR + PKCE `S256`) is also supported.
- **Least privilege:** Prefer `--perms read` or `--perms read,write` when `exec` is not needed, and use `--ttl <hours>` for temporary access.
- **Keep secrets private:** Never share or commit Bearer tokens, `~/.mcpx/config.json`, `~/.mcpx/registry.json`, `~/.mcpx/oauth.json`, or files inside `~/.mcpx/secrets/`. If a token leaks, run `mcpx rotate <slug>`, `mcpx pause <slug>`, or `mcpx down`.
- **Filesystem sandbox:** Blocks filesystem/drive roots, WSL `/`, `MCPX_HOME`, package directory, absolute paths, `..`, null bytes, symlink escapes, `.git/`, `.env*` (except examples), SSH keys, and `.pem/.key/.pfx/.p12/.jks/.sqlite*`.
- **Safe deletion:** `delete_file` moves files to `~/.mcpx/.trash/` instead of permanently deleting them.
- **Terminal allowlist:** Runs with `shell: false`, `extendEnv: false`, strict subcommand allowlists, timeout caps (`1s`–`120s`), and output truncation (`24,000` chars).
- **Rate limit & audit:** Per-endpoint limit (`rateLimitPerMin`, default `120`) and JSONL audit log in `~/.mcpx/logs/audit.jsonl`.

---

## Troubleshooting

- **Run `mcpx doctor` first** to separate Node/mcpx network issues from `tailscaled` issues.
- **Direct connection times out behind a proxy:** Set `mcpx config --proxy http://127.0.0.1:<port>` or `mcpx config --proxy auto`.
- **Browser shows `Method not allowed` on `/mcp/<slug>`:** Expected for `GET` requests — MCP uses `POST`. Test `/health` in the browser instead.
- **Tailscale not found in WSL 2:** `mcpx` checks both `tailscale` and `tailscale.exe`. Override with `MCPX_TAILSCALE_BIN` or `tailscale.binaryPath` in `~/.mcpx/config.json`.
- **Check denied or failed calls:** Run `mcpx logs <slug>`.

See [config.example.json](./config.example.json) for a clean configuration template.

---

## License

MIT © [mehrh](./LICENSE)
