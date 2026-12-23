<div align="center">

<img src="./assets/banner.jpg" alt="mcpx banner" width="100%" />

# mcpx

**هاپ مرکزی CLI برای اجرای چندین پروژه MCP از راه دور روی Windows، Linux و WSL 2**

[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](../LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20WSL%202-3b82f6.svg)](#windows-و-wsl-2)

**[English](../README.md)** · **[فارسی](./README.fa.md)**

</div>

---

<div dir="rtl">

> [!WARNING]
> **هشدار امنیتی:** وقتی `mcpx` را با **Tailscale Funnel** یا یک ریورس‌پروکسی عمومی اجرا می‌کنید، اندپوینت‌های MCP شما از اینترنت در دسترس هستند. بسته به مجوز هر پروژه، کلاینت احراز هویت‌شده می‌تواند فایل‌ها را بخواند، ویرایش کند یا دستورات مجاز را اجرا کند.
>
> - احراز هویت به‌صورت پیش‌فرض فعال است و در حالت عمومی نمی‌توان بدون توکن Funnel را باز کرد.
> - هرگز توکن‌ها، فایل‌های تنظیمات و کلیدهای داخل پوشه کاربری را منتشر یا کامیت نکنید.
> - اگر توکنی لو رفت، بلافاصله آن را عوض کنید یا اندپوینت را متوقف کنید.

</div>

---

<div dir="rtl">

## نصب

پیشنیاز این ابزار نسخه ۲۰ یا بالاتر Node.js است. هیچ اسکریپت نصب خودکاری ندارد و Tailscale را خودکار دانلود نمی‌کند.

</div>

```bash
npm install -g @mehrh/mcpx
```

<div dir="rtl">

همه اطلاعات کاربر خارج از پوشه پکیج و در مسیر خانگی ذخیره می‌شود. روی لینوکس و WSL دسترسی فایل‌های حساس به‌صورت خودکار محدود می‌شود و روی ویندوز بدون ایجاد خطا محدودسازی انجام می‌گیرد.

</div>

```text
~/.mcpx/
├── config.json       # Hub mode, port, proxy, auth, Tailscale, GSC endpoints
├── registry.json     # Registered endpoints & SHA-256 token hashes
├── oauth.json        # OAuth 2.1 clients & token hashes
├── secrets/          # Optional Google Search Console JSON keys
├── logs/audit.jsonl  # Structured audit log
└── .trash/           # Soft-deleted files moved by delete_file
```

---

<div dir="rtl">

## شروع سریع

برای راه‌اندازی اولیه یک بار دستور init را اجرا کنید، سپس با doctor سلامت سیستم را چک کنید و پروژه‌هایتان را با add ثبت کنید.

</div>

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

<div dir="rtl">

برای اجرای فقط لوکال بدون Tailscale:

</div>

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
mcpx start
```

<div dir="rtl">

بررسی سلامت سرویس لوکال:

</div>

```bash
curl http://127.0.0.1:8787/health
# {"status":"ok","service":"mcpx-hub"}
```

---

<div dir="rtl">

## معماری

</div>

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

<div dir="rtl">

## Windows و WSL 2

روی هر سیستم فقط یک Hub کافی است:

- **کاربران ویندوز همراه با WSL:** پکیج را فقط یک بار به‌صورت سراسری روی ویندوز نصب کنید و داخل WSL نسخه دوم نصب نکنید. پروژه‌های WSL را از ویندوز با پرچم مخصوص WSL ثبت کنید.
- **کاربران لینوکس خالص:** پکیج را داخل همان لینوکس نصب کرده و پروژه‌ها را مستقیم اضافه کنید.
- **نکته مسیر در WSL:** چون WSL به‌صورت پیش‌فرض PATH ویندوز را می‌خواند، ممکن است شیم ویندوزی داخل شل WSL دیده شود. هنگام مدیریت Hub ویندوزی، دستورات را در PowerShell یا CMD اجرا کنید. ابزار در WSL هر دو باینری لینوکسی و ویندوزی Tailscale را خودکار تشخیص می‌دهد.

</div>

---

<div dir="rtl">

## حالت‌های دسترسی و تنظیمات پروکسی

### حالت‌های دسترسی

</div>

| Mode | Behavior | Default Auth |
| --- | --- | --- |
| `tailscale` | Default. Optional Tailscale Funnel HTTPS (`443`, `8443`, or `10000`). | **Required (ON)** |
| `local` | Binds to `127.0.0.1` only. No Tailscale required. | ON (configurable) |
| `custom` | Behind your own reverse proxy (Nginx, Caddy, Cloudflare Tunnel, etc.). | **Required (ON)** |

<div dir="rtl">

### تنظیمات پروکسی خروجی

حالت پیش‌فرض اتصال مستقیم است و به متغیرهای پروکسی سیستم احترام می‌گذارد. حالت خودکار فقط در صورت فعال‌سازی کاربر پورت‌های رایج لوکال را بررسی می‌کند.

</div>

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

---

<div dir="rtl">

## مرجع دستورات

</div>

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

<div dir="rtl">

## امنیت

- تمام توکن‌ها با هش امن ذخیره و به روش مقاوم در برابر حملات زمانی بررسی می‌شوند.
- از احراز هویت Bearer، هدر کلید API و استاندارد OAuth 2.1 پشتیبانی می‌شود.
- سندباکس فایل‌سیستم از خروج مسیر، دسترسی به فایل‌های محیطی و کلیدهای خصوصی جلوگیری می‌کند.
- فایل‌های حذف‌شده به جای حذف کامل به پوشه زباله‌دان منتقل می‌شوند.
- تمام درخواست‌ها و تصمیم‌های امنیتی در لاگ ساختاریافته ثبت می‌شوند.

</div>

---

<div dir="rtl">

## اتصال اختیاری به Google Search Console

برای افزودن ابزارهای آنالیز، بررسی ایندکس و مدیریت سایت‌مپ:

</div>

```bash
mcpx gsc-add -n gsc-mysite -s sc-domain:example.com -k /path/to/service-account.json
mcpx gsc-test gsc-mysite
mcpx gsc-link my-app gsc-mysite
mcpx gsc-unlink my-app gsc-mysite
```

<div dir="rtl">

نمونه کامل فایل تنظیمات در فایل [config.example.json](../config.example.json) قرار دارد.

</div>

---

<div dir="rtl">

## لایسنس

MIT © [mehrh](../LICENSE)

</div>
