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

با <code dir="ltr">mcpx</code> می‌توانید برای هر پروژه لوکال خودتان (لاراول، ری‌اکت، وردپرس، Node، پایتون یا WSL همراه با Sail) یک اندپوینت **MCP** امن روی **Tailscale Funnel** بسازید و آن را مستقیم به **Gemini**، **ChatGPT**، **Claude** یا هر چت هوش مصنوعی سازگار با MCP وصل کنید. این‌طوری می‌توانید مستقیم از داخل چت فایل‌ها را بخوانید و ویرایش کنید، کد را جستجو کنید، <code dir="ltr">git diff</code> بگیرید و تست‌ها و دستورات مجاز را اجرا کنید.

---

## پیش‌نیازها

- نسخه ۲۰ یا بالاتر **Node.js**
- **[Tailscale](https://tailscale.com/download)** — برای رساندن چت‌های ابری مثل Gemini، ChatGPT و Claude به سیستم لوکال شما از طریق HTTPS عمومی **لازم است** (خودکار نصب نمی‌شود).

## نصب

این پکیج هیچ اسکریپت نصب خودکاری ندارد و Tailscale را بدون اجازه شما دانلود یا نصب نمی‌کند.

</div>

```bash
npm install -g @mehrh/mcpx
```

<div dir="rtl">

تمام تنظیمات و داده‌های کاربر خارج از پوشه پکیج و در مسیر <code dir="ltr">~/.mcpx/</code> ذخیره می‌شود (با متغیر محیطی <code dir="ltr">MCPX_HOME</code> قابل تغییر است):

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

روی لینوکس و WSL 2 دسترسی پوشه‌ها روی <code dir="ltr">0700</code> و فایل‌های کانفیگ و کلید روی <code dir="ltr">0600</code> قرار می‌گیرد. روی ویندوز محدودسازی دسترسی با <code dir="ltr">icacls</code> انجام می‌شود و هیچ خطایی در استارتاپ ایجاد نمی‌کند.

---

## شروع سریع

### ۱. راه‌اندازی اولیه

یک بار دستور زیر را در هر مسیری اجرا کنید تا فایل <code dir="ltr">~/.mcpx/config.json</code> ساخته شود. این ویزارد حالت اجرا، پورت، پروکسی خروجی و وضعیت نصب و لاگین Tailscale را بررسی می‌کند و اگر Tailscale نصب یا لاگین نبود، فقط با تأیید صریح شما دستور نصب یا لاگین را اجرا می‌کند.

</div>

```bash
mcpx init
```

<div dir="rtl">

حالت غیرتعاملی (مناسب اسکریپت یا تست لوکال):

</div>

```bash
mcpx init --non-interactive --mode local --proxy none --port 8787
```

<div dir="rtl">

### ۲. بررسی سلامت سیستم

این دستور نسخه Node، اعتبار کانفیگ و رجیستری، پرمیشن کلیدها، اتصال خروجی HTTPS خود Node (جدا از وضعیت <code dir="ltr">tailscaled</code>)، وضعیت Tailscale و سلامت هاب لوکال را به‌صورت مجزا بررسی می‌کند.

</div>

```bash
mcpx doctor
```

<div dir="rtl">

### ۳. ثبت پروژه

داخل پوشه هر پروژه دستور <code dir="ltr">add</code> را اجرا کنید. توکن نمایش‌داده‌شده را همان لحظه ذخیره کنید؛ تنها هش SHA-256 آن نگهداری می‌شود.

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
# Start Hub and enable Tailscale Funnel
mcpx up

# Start local Hub only (without touching Tailscale)
mcpx start

# Close Tailscale Funnel exposure
mcpx down
```

<div dir="rtl">

### ۵. اتصال به Gemini، ChatGPT یا Claude

آدرس اندپوینت نمایش‌داده‌شده در <code dir="ltr">mcpx add</code> یا <code dir="ltr">mcpx list</code> را به‌عنوان کانکتور MCP از راه دور در چت هوش مصنوعی وارد کنید:

- آدرس اندپوینت: <code dir="ltr">https://&lt;your-tailnet-host&gt;/mcp/&lt;slug&gt;</code>
- احراز هویت: هدر <code dir="ltr">Authorization: Bearer &lt;token&gt;</code>، هدر <code dir="ltr">X-API-Key</code> یا جریان OAuth 2.1

بعد از اتصال، چت شما می‌تواند فایل‌های پروژه را بخواند و ویرایش کند، در کد جستجو کند، <code dir="ltr">git diff</code> بگیرد و تست‌ها و دستورات مجاز مثل <code dir="ltr">php artisan test</code>، <code dir="ltr">npm test</code> یا <code dir="ltr">pytest</code> را اجرا کند.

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

- **کاربران ویندوز همراه با WSL:** پکیج <code dir="ltr">@mehrh/mcpx</code> را فقط یک بار به‌صورت سراسری روی ویندوز نصب کنید و داخل WSL نسخه دوم نصب نکنید. پروژه‌های WSL را از ویندوز با فلگ <code dir="ltr">--wsl</code> ثبت کنید.
- **کاربران لینوکس یا WSL مستقل:** پکیج را داخل همان محیط لینوکس نصب کرده و پروژه‌ها را مستقیم با <code dir="ltr">mcpx add .</code> اضافه کنید.
- **نکته تداخل PATH در WSL:** چون WSL به‌صورت پیش‌فرض مسیر <code dir="ltr">PATH</code> ویندوز را می‌خواند، ممکن است شیم ویندوزی <code dir="ltr">mcpx</code> داخل شل WSL دیده شود. هنگام مدیریت هاب ویندوزی، دستورات را در PowerShell یا CMD اجرا کنید. ابزار در WSL 2 هر دو باینری <code dir="ltr">tailscale</code> و <code dir="ltr">tailscale.exe</code> را خودکار تشخیص می‌دهد.

---

## حالت‌های دسترسی

مقدار <code dir="ltr">mode</code> در فایل <code dir="ltr">~/.mcpx/config.json</code> مشخص می‌کند هاب چطور در دسترس باشد:

| حالت | توضیح | احراز هویت |
| --- | --- | --- |
| <code dir="ltr">tailscale</code> | پیش‌فرض و روش اصلی. انتشار روی HTTPS عمومی با Tailscale Funnel روی پورت‌های ۴۴۳، ۸۴۴۳ یا ۱۰۰۰۰. | الزامی و فعال |
| <code dir="ltr">local</code> | فقط روی لوکال‌هاست برای تست داخلی روی سیستم خودتان. | فعال (قابل تنظیم) |
| <code dir="ltr">custom</code> | پیشرفته: اجرا پشت ریورس‌پروکسی اختصاصی مثل Nginx، Caddy یا Cloudflare Tunnel. | الزامی و فعال |

---

## تنظیمات پروکسی خروجی

حالت پیش‌فرض اتصال مستقیم (<code dir="ltr">none</code>) است و به متغیرهای محیطی پروکسی سیستم (<code dir="ltr">HTTPS_PROXY</code>، <code dir="ltr">HTTP_PROXY</code> و <code dir="ltr">ALL_PROXY</code>) احترام می‌گذارد.

| مقدار | رفتار |
| --- | --- |
| <code dir="ltr">none</code> | پیش‌فرض. اتصال مستقیم و احترام به متغیر پروکسی سیستم در صورت تنظیم بودن. |
| <code dir="ltr">http://127.0.0.1:PORT</code> | استفاده صریح از پروکسی HTTP (نام کاربری و رمز در لاگ‌ها مخفی می‌شوند). |
| <code dir="ltr">auto</code> | فقط با فعال‌سازی کاربر: پورت‌های رایج لوکال (۱۰۸۰۸، ۷۸۹۰ و ۲۰۸۰) را بررسی می‌کند. |

</div>

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

<div dir="rtl">

در زمان اجرا، منبع دقیق پروکسی مؤثر به‌صورت شفاف چاپ می‌شود. دستور <code dir="ltr">mcpx doctor</code> نیز اتصال HTTPS خود Node را جدا از وضعیت <code dir="ltr">tailscaled</code> تست می‌کند.

---

## مرجع دستورات

| دستور | کاربرد |
| --- | --- |
| <code dir="ltr">mcpx init</code> | ویزارد راه‌اندازی اولیه کانفیگ، پروکسی و بررسی Tailscale |
| <code dir="ltr">mcpx doctor</code> | بررسی Node، کانفیگ، پرمیشن کلیدها، اتصال اینترنت، Tailscale و سلامت هاب |
| <code dir="ltr">mcpx add [dir]</code> | ثبت پروژه جدید با پشتیبانی از نام دلخواه، WSL، پروفایل، سطح دسترسی و انقضا |
| <code dir="ltr">mcpx list [--json]</code> | نمایش لیست اندپوینت‌های ثبت‌شده بدون نمایش توکن خام |
| <code dir="ltr">mcpx pause &lt;slug&gt;</code> | مسدودسازی موقت یک اندپوینت |
| <code dir="ltr">mcpx resume &lt;slug&gt;</code> | فعال‌سازی مجدد اندپوینت متوقف‌شده |
| <code dir="ltr">mcpx rotate &lt;slug&gt;</code> | ساخت توکن جدید و ابطال فوری توکن قبلی |
| <code dir="ltr">mcpx remove &lt;slug&gt;</code> | حذف اندپوینت از رجیستری |
| <code dir="ltr">mcpx config</code> | تغییر پورت، حالت اجرا، آدرس عمومی و پروکسی |
| <code dir="ltr">mcpx status</code> | نمایش حالت، پروکسی، وضعیت Tailscale، آدرس عمومی و تعداد اندپوینت‌ها |
| <code dir="ltr">mcpx up</code> | اجرای هاب و فعال‌سازی Tailscale Funnel |
| <code dir="ltr">mcpx down</code> | بستن دسترسی عمومی Tailscale Funnel |
| <code dir="ltr">mcpx start</code> | اجرای فقط لوکال هاب بدون تغییر در Tailscale |
| <code dir="ltr">mcpx logs [slug]</code> | نمایش آخرین رکوردهای لاگ رویدادها |
| <code dir="ltr">mcpx help [command]</code> | نمایش راهنمای کوتاه یا فلگ‌های یک دستور خاص |

---

## اتصال به Google Search Console (اختیاری)

با افزودن کلید JSON مربوط به Service Account گوگل می‌توانید آمار جستجو، بررسی ایندکس و سایت‌مپ را از طریق MCP مدیریت کنید. فایل کلید با پرمیشن محدود داخل پوشه کلیدها کپی می‌شود.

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

- **احراز هویت پیش‌فرض:** دستور <code dir="ltr">mcpx up</code> در صورت غیرفعال بودن احراز هویت اجازه باز کردن Funnel را نمی‌دهد. توکن‌ها با SHA-256 هش و با <code dir="ltr">timingSafeEqual</code> بررسی می‌شوند و استاندارد OAuth 2.1 نیز فعال است.
- **حداقل دسترسی:** تا جای ممکن از دسترسی <code dir="ltr">read</code> یا <code dir="ltr">read,write</code> استفاده کنید و برای دسترسی‌های موقت از فلگ <code dir="ltr">--ttl</code> بهره ببرید.
- **محافظت از اطلاعات حساس:** هرگز توکن‌ها و فایل‌های <code dir="ltr">~/.mcpx/config.json</code>، <code dir="ltr">~/.mcpx/registry.json</code>، <code dir="ltr">~/.mcpx/oauth.json</code> یا محتوای پوشه <code dir="ltr">~/.mcpx/secrets/</code> را منتشر نکنید. در صورت افشای توکن بلافاصله <code dir="ltr">mcpx rotate</code>، <code dir="ltr">mcpx pause</code> یا <code dir="ltr">mcpx down</code> را اجرا کنید.
- **سندباکس فایل‌سیستم:** ریشه درایوها و WSL، پوشه تنظیمات و پکیج، مسیرهای مطلق، خروج از ریشه با <code dir="ltr">..</code> یا symlink، پوشه <code dir="ltr">.git/</code>، فایل‌های محیطی <code dir="ltr">.env</code> (به‌جز نمونه‌ها)، کلیدهای SSH و پسوندهای <code dir="ltr">.pem</code>، <code dir="ltr">.key</code>، <code dir="ltr">.pfx</code>، <code dir="ltr">.p12</code>، <code dir="ltr">.jks</code> و <code dir="ltr">.sqlite</code> مسدود هستند.
- **حذف ایمن:** ابزار <code dir="ltr">delete_file</code> به جای حذف دائمی، فایل را به پوشه <code dir="ltr">~/.mcpx/.trash/</code> منتقل می‌کند.
- **کنترل ترمینال و نرخ درخواست:** دستورات با <code dir="ltr">shell: false</code>، بدون ارث‌بری متغیرهای محیطی اضافه و بر اساس لیست مجاز اجرا می‌شوند. محدودیت پیش‌فرض ۱۲۰ درخواست در دقیقه و ثبت کامل رویدادها در <code dir="ltr">~/.mcpx/logs/audit.jsonl</code> فعال است.

---

## عیب‌یابی

- ابتدا <code dir="ltr">mcpx doctor</code> را اجرا کنید تا مشکل شبکه خروجی Node از وضعیت <code dir="ltr">tailscaled</code> تفکیک شود.
- اگر اتصال مستقیم پشت پروکسی تایم‌اوت می‌خورد، مقدار <code dir="ltr">proxy</code> را روی آدرس دستی یا <code dir="ltr">auto</code> قرار دهید.
- نمایش پیام <code dir="ltr">Method not allowed</code> در مرورگر روی <code dir="ltr">/mcp/&lt;slug&gt;</code> طبیعی است، چون MCP با درخواست <code dir="ltr">POST</code> کار می‌کند؛ در مرورگر مسیر <code dir="ltr">/health</code> را تست کنید.
- اگر Tailscale در WSL 2 پیدا نشد، می‌توانید مسیر آن را با متغیر <code dir="ltr">MCPX_TAILSCALE_BIN</code> یا فیلد <code dir="ltr">tailscale.binaryPath</code> مشخص کنید.
- برای بررسی درخواست‌های ردشده از <code dir="ltr">mcpx logs &lt;slug&gt;</code> استفاده کنید.

نمونه کامل فایل تنظیمات در [config.example.json](../config.example.json) موجود است.

---

## لایسنس

MIT © [mehrh](../LICENSE)

</div>
