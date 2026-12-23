<div align="center">

<img src="./assets/banner.jpg" alt="mcpx banner" width="560" />

# mcpx

**تبدیل پروژه‌های لوکال به اندپوینت MCP برای استفاده در Gemini، ChatGPT و Claude**

[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](../LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20WSL%202-3b82f6.svg)](#windows-و-wsl-2)

**[English](../README.md)** · **[فارسی](./README.fa.md)**

</div>

---

<div dir="rtl">

ابزارهای کدنویسی مبتنی بر ایجنت مثل **Antigravity**، **Codex** و **Claude Code** برای جلو بردن پروژه‌ها عالی‌اند، اما چه در پلن رایگان و چه در پلن پرو خیلی سریع به محدودیت مصرف می‌خورند.

با **`mcpx`** می‌توانید برای هر پروژه لوکال خودتان (مثل لاراول، ری‌اکت، وردپرس، Node، پایتون یا WSL + Sail) یک اندپوینت **MCP** امن روی **Tailscale Funnel** بسازید و آن را مستقیم به **Gemini**، **ChatGPT**، **Claude** یا هر چت هوش مصنوعی سازگار با MCP وصل کنید. این‌طوری می‌توانید بدون درگیر شدن با محدودیت‌های سخت ایجنت‌ها، مستقیم از داخل چت فایل‌ها را بخوانید و ویرایش کنید، کد را جستجو کنید، `git diff` بگیرید و تست‌ها و دستورات مجاز را اجرا کنید.

از آنجا که چت‌های ابری مثل Gemini، ChatGPT و Claude برای دسترسی به سیستم شما به یک آدرس HTTPS عمومی نیاز دارند، روش اصلی کار با `mcpx` استفاده از **Tailscale Funnel** است (حالت‌های `local` و `custom` فقط برای کاربران پیشرفته یا تست لوکال در دسترس هستند).

---

## پیش‌نیازها

- نسخه ۲۰ یا بالاتر **Node.js**
- **اختیاری:** نصب [Tailscale](https://tailscale.com/download) (فقط در صورت استفاده از Tailscale Funnel)

## نصب

هیچ اسکریپت `postinstall` وجود ندارد و Tailscale هرگز به‌صورت خودکار دانلود یا نصب نمی‌شود.

</div>

```bash
npm install -g @mehrh/mcpx
```

<div dir="rtl">

تمام تنظیمات و داده‌های کاربر خارج از پوشه پکیج و در مسیر خانگی `~/.mcpx/` ذخیره می‌شود (با متغیر محیطی `MCPX_HOME` قابل تغییر است):

</div>

```text
~/.mcpx/
├── config.json       # Hub mode, port, proxy, auth, Tailscale, GSC endpoints
├── registry.json     # Registered projects & SHA-256 token hashes
├── oauth.json        # OAuth 2.1 clients & token hashes
├── secrets/          # Optional Google Search Console JSON keys
├── logs/audit.jsonl  # Audit log
└── .trash/           # Soft-deleted files moved by delete_file
```

<div dir="rtl">

روی لینوکس و WSL 2 دسترسی پوشه‌ها روی `0700` و فایل‌های کانفیگ و کلید روی `0600` قرار می‌گیرد. روی ویندوز محدودسازی دسترسی با `icacls` به‌صورت بهترین تلاش و بدون ایجاد خطا انجام می‌شود.

---

## شروع سریع

### ۱. راه‌اندازی اولیه

یک بار دستور زیر را در هر مسیری اجرا کنید تا فایل `~/.mcpx/config.json` ساخته شود. این ویزارد حالت دسترسی، پورت، پروکسی خروجی و وضعیت Tailscale را بررسی می‌کند و اگر Tailscale نصب یا لاگین نبود، فقط با تأیید صریح شما (`y/N`) دستور نصب یا لاگین را اجرا می‌کند.

</div>

```bash
mcpx init
```

<div dir="rtl">

حالت غیرتعاملی (برای اجرای لوکال بدون Tailscale):

</div>

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
```

<div dir="rtl">

### ۲. بررسی سلامت سیستم

این دستور نسخه Node، اعتبار کانفیگ و رجیستری، پرمیشن کلیدها، اتصال خروجی HTTPS خود Node (جدا از `tailscaled`)، وضعیت Tailscale و سلامت هاب لوکال را جداگانه بررسی می‌کند.

</div>

```bash
mcpx doctor
```

<div dir="rtl">

### ۳. ثبت پروژه

داخل پوشه هر پروژه دستور `add` را اجرا کنید. توکن نمایش‌داده‌شده را همان لحظه ذخیره کنید؛ تنها هش SHA-256 آن نگهداری می‌شود.

</div>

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

<div dir="rtl">

### ۴. اجرای هاب

</div>

```bash
# Start Hub (and enable Tailscale Funnel when mode is "tailscale")
mcpx up

# Start local Hub only (without touching Tailscale)
mcpx start

# Close Tailscale Funnel exposure
mcpx down
```

<div dir="rtl">

### ۵. اتصال به Gemini، ChatGPT یا Claude

آدرس اندپوینت نمایش‌داده‌شده در `mcpx add` یا `mcpx list` را به‌عنوان کانکتور MCP از راه دور در چت هوش مصنوعی وارد کنید:

- آدرس اندپوینت به‌شکل `https://<your-tailnet-host>/mcp/<slug>` است.
- احراز هویت از طریق هدر `Authorization: Bearer <token>`، هدر `X-API-Key` یا جریان OAuth 2.1 انجام می‌شود.

بعد از اتصال، چت شما می‌تواند فایل‌های پروژه را بخواند و ویرایش کند، در کد جستجو کند، `git diff` بگیرد و تست‌ها و دستورات مجاز (مثل `php artisan test`، `npm test` یا `pytest`) را اجرا کند.

تست سلامت سرویس:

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

روی هر سیستم فقط یک هاب کافی است:

- **کاربران ویندوز همراه با WSL:** پکیج `@mehrh/mcpx` را فقط یک بار به‌صورت سراسری روی ویندوز نصب کنید و داخل WSL نسخه دوم نصب نکنید. پروژه‌های WSL را از ویندوز با فلگ `--wsl` ثبت کنید.
- **کاربران لینوکس یا WSL مستقل:** پکیج را داخل همان محیط لینوکس نصب کرده و پروژه‌ها را مستقیم با `mcpx add .` اضافه کنید.
- **نکته تداخل PATH در WSL:** چون WSL به‌صورت پیش‌فرض مسیر `PATH` ویندوز را می‌خواند، ممکن است شیم ویندوزی `mcpx` داخل شل WSL دیده شود. هنگام مدیریت هاب ویندوزی، دستورات را در PowerShell یا CMD اجرا کنید. ابزار در WSL 2 هر دو باینری `tailscale` و `tailscale.exe` را خودکار تشخیص می‌دهد.

---

## حالت‌های دسترسی

مقدار `mode` در فایل `~/.mcpx/config.json` مشخص می‌کند هاب چطور در دسترس باشد:

| حالت | توضیح | احراز هویت پیش‌فرض |
| --- | --- | --- |
| `tailscale` | پیش‌فرض. انتشار اختیاری روی HTTPS با Tailscale Funnel (پورت `443`، `8443` یا `10000`). | الزامی و فعال |
| `local` | فقط روی `127.0.0.1` بدون نیاز به Tailscale. | فعال (قابل تنظیم) |
| `custom` | پشت ریورس‌پروکسی اختصاصی (Nginx، Caddy، Cloudflare Tunnel و...). | الزامی و فعال |

---

## تنظیمات پروکسی خروجی

حالت پیش‌فرض اتصال مستقیم (`none`) است و به متغیرهای محیطی پروکسی سیستم (`HTTPS_PROXY`، `HTTP_PROXY` و `ALL_PROXY`) احترام می‌گذارد.

| مقدار | رفتار |
| --- | --- |
| `"none"` *(پیش‌فرض)* | اتصال مستقیم؛ در صورت تنظیم بودن پروکسی سیستم از آن استفاده می‌کند. |
| `"http://127.0.0.1:PORT"` | استفاده صریح از پروکسی HTTP (نام کاربری و رمز در لاگ‌ها مخفی می‌شوند). |
| `"auto"` | فقط با فعال‌سازی کاربر: پورت‌های رایج لوکال (`10808`، `7890` و `2080`) را بررسی می‌کند وگرنه به متغیر سیستم یا اتصال مستقیم برمی‌گردد. |

</div>

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

<div dir="rtl">

در زمان اجرا، منبع دقیق پروکسی مؤثر به‌صورت شفاف چاپ می‌شود. دستور `mcpx doctor` نیز اتصال HTTPS خود Node را جدا از وضعیت `tailscaled` تست می‌کند.

---

## مرجع دستورات

| دستور | کاربرد |
| --- | --- |
| `mcpx init` | ویزارد راه‌اندازی اولیه `~/.mcpx/config.json`، پروکسی و بررسی اختیاری Tailscale |
| `mcpx doctor` | بررسی Node، کانفیگ، پرمیشن کلیدها، اتصال خروجی HTTPS، Tailscale و سلامت هاب |
| `mcpx add [dir]` | ثبت پروژه جدید با پشتیبانی از `-n`، `-w`، `-p`، `--perms`، `--no-sail` و `--ttl` |
| `mcpx list [--json]` | نمایش لیست اندپوینت‌های ثبت‌شده (بدون توکن خام) |
| `mcpx pause <slug>` | مسدودسازی موقت اندپوینت با خطای `403` |
| `mcpx resume <slug>` | فعال‌سازی مجدد اندپوینت متوقف‌شده |
| `mcpx rotate <slug>` | ساخت توکن جدید و ابطال فوری توکن قبلی |
| `mcpx remove <slug>` | حذف اندپوینت از `registry.json` |
| `mcpx config` | تغییر تنظیمات (`--port`، `--mode`، `--public-url`، `--proxy` و `--funnel-port`) |
| `mcpx status` | نمایش وضعیت مد، پروکسی، Tailscale، آدرس عمومی و تعداد اندپوینت‌ها |
| `mcpx up` | اجرای هاب (و فعال‌سازی Funnel در حالت `tailscale`) |
| `mcpx down` | بستن دسترسی عمومی Tailscale Funnel |
| `mcpx start` | اجرای فقط لوکال هاب بدون تغییر در Tailscale |
| `mcpx logs [slug] [-n <count>]` | نمایش آخرین رکوردهای audit log |
| `mcpx help [command]` | نمایش راهنمای کوتاه یا فلگ‌های یک دستور خاص |

---

## اتصال به Google Search Console (اختیاری)

با افزودن کلید JSON مربوط به Service Account گوگل می‌توانید آمار جستجو، بررسی ایندکس و سایت‌مپ را از طریق MCP مدیریت کنید. فایل کلید با پرمیشن محدود داخل `~/.mcpx/secrets/` کپی می‌شود.

</div>

```bash
mcpx gsc-add -n gsc-mysite -s sc-domain:example.com -k /path/to/service-account.json
mcpx gsc-test gsc-mysite

# Optional: attach GSC tools to an existing project endpoint
mcpx gsc-link my-app gsc-mysite
mcpx gsc-unlink my-app gsc-mysite
```

<div dir="rtl">

---

## امنیت

در حالت Tailscale Funnel یا ریورس‌پروکسی عمومی، اندپوینت‌ها از اینترنت در دسترس هستند و کلاینت احراز هویت‌شده مطابق مجوز هر پروژه می‌تواند به فایل‌ها دسترسی داشته باشد یا دستورات مجاز را اجرا کند:

- **احراز هویت پیش‌فرض:** دستور `mcpx up` در صورت غیرفعال بودن احراز هویت اجازه باز کردن Funnel را نمی‌دهد. توکن‌ها با SHA-256 هش و با `timingSafeEqual` بررسی می‌شوند و OAuth 2.1 (DCR + PKCE S256) نیز فعال است.
- **حداقل دسترسی:** تا جای ممکن از دسترسی `read` یا `read,write` استفاده کنید و برای دسترسی‌های موقت از `--ttl` بهره ببرید.
- **محافظت از اطلاعات حساس:** هرگز توکن‌ها، فایل‌های `~/.mcpx/config.json`، `~/.mcpx/registry.json`، `~/.mcpx/oauth.json` یا پوشه `~/.mcpx/secrets/` را منتشر نکنید. در صورت افشای توکن بلافاصله `mcpx rotate`، `mcpx pause` یا `mcpx down` را اجرا کنید.
- **سندباکس فایل‌سیستم:** ریشه درایوها و WSL، پوشه `MCPX_HOME` و پکیج، مسیرهای مطلق، `..`، خروجی symlink، پوشه `.git/`، فایل‌های `.env` (به‌جز نمونه‌ها)، کلیدهای SSH و پسوندهای `.pem/.key/.pfx/.p12/.jks/.sqlite*` مسدود هستند.
- **حذف ایمن:** ابزار `delete_file` به جای حذف دائمی، فایل را به `~/.mcpx/.trash/` منتقل می‌کند.
- **کنترل ترمینال و نرخ درخواست:** دستورات با `shell: false`، بدون ارث‌بری متغیرهای محیطی اضافه و بر اساس لیست مجاز اجرا می‌شوند. محدودیت پیش‌فرض ۱۲۰ درخواست در دقیقه و ثبت کامل رویدادها در `~/.mcpx/logs/audit.jsonl` فعال است.

---

## عیب‌یابی

- ابتدا `mcpx doctor` را اجرا کنید تا مشکل شبکه خروجی Node از وضعیت `tailscaled` تفکیک شود.
- اگر اتصال مستقیم پشت پروکسی تایم‌اوت می‌خورد، مقدار `proxy` را روی آدرس دستی یا `auto` قرار دهید.
- نمایش پیام `Method not allowed` در مرورگر روی `/mcp/<slug>` طبیعی است، چون MCP با درخواست `POST` کار می‌کند؛ در مرورگر مسیر `/health` را تست کنید.
- اگر Tailscale در WSL 2 پیدا نشد، می‌توانید مسیر آن را با `MCPX_TAILSCALE_BIN` یا فیلد `tailscale.binaryPath` مشخص کنید.
- برای بررسی درخواست‌های ردشده از `mcpx logs <slug>` استفاده کنید.

نمونه کامل فایل تنظیمات در [config.example.json](../config.example.json) موجود است.

---

## لایسنس

MIT © [mehrh](../LICENSE)

</div>
