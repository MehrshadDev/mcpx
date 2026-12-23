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

با <code dir="ltr">&lrm;mcpx&lrm;</code> می‌توانید برای هر پروژه لوکال خودتان (لاراول، ری‌اکت، وردپرس، Node، پایتون یا WSL همراه با Sail) یک اندپوینت **MCP** امن روی **Tailscale Funnel** بسازید و آن را مستقیم به **Gemini**، **ChatGPT**، **Claude** یا هر چت هوش مصنوعی سازگار با MCP وصل کنید. این‌طوری می‌توانید مستقیم از داخل چت فایل‌ها را بخوانید و ویرایش کنید، کد را جستجو کنید، <code dir="ltr">&lrm;git diff&lrm;</code> بگیرید و تست‌ها و دستورات مجاز را اجرا کنید.

---

## پیش‌نیازها

- نسخه ۲۰ یا بالاتر **Node.js**
- **[Tailscale](https://tailscale.com/download)**

## نصب

</div>

```bash
npm install -g @mehrh/mcpx
```

<div dir="rtl">

تمام تنظیمات و داده‌های کاربر خارج از پوشه پکیج و در مسیر <code dir="ltr">&lrm;~/.mcpx/&lrm;</code> ذخیره می‌شود (با متغیر محیطی <code dir="ltr">&lrm;MCPX_HOME&lrm;</code> قابل تغییر است):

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

روی لینوکس و WSL 2 دسترسی پوشه‌ها روی <code dir="ltr">&lrm;0700&lrm;</code> و فایل‌های کانفیگ و کلید روی <code dir="ltr">&lrm;0600&lrm;</code> قرار می‌گیرد. روی ویندوز محدودسازی دسترسی با <code dir="ltr">&lrm;icacls&lrm;</code> انجام می‌شود و هیچ خطایی در استارتاپ ایجاد نمی‌کند.

---

## شروع سریع

### ۱. راه‌اندازی اولیه

یک بار دستور زیر را در هر مسیری اجرا کنید تا فایل <code dir="ltr">&lrm;~/.mcpx/config.json&lrm;</code> ساخته شود. این ویزارد حالت اجرا، پورت، پروکسی خروجی و وضعیت نصب و لاگین Tailscale را بررسی می‌کند و اگر Tailscale نصب یا لاگین نبود، فقط با تأیید صریح شما دستور نصب یا لاگین را اجرا می‌کند.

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

این دستور نسخه Node، اعتبار کانفیگ و رجیستری، پرمیشن کلیدها، اتصال خروجی HTTPS خود Node (جدا از وضعیت <code dir="ltr">&lrm;tailscaled&lrm;</code>)، وضعیت Tailscale و سلامت هاب لوکال را به‌صورت مجزا بررسی می‌کند.

</div>

```bash
mcpx doctor
```

<div dir="rtl">

### ۳. ثبت پروژه

داخل پوشه هر پروژه دستور <code dir="ltr">&lrm;add&lrm;</code> را اجرا کنید. توکن نمایش‌داده‌شده را همان لحظه ذخیره کنید؛ تنها هش SHA-256 آن نگهداری می‌شود.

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

آدرس اندپوینت نمایش‌داده‌شده در <code dir="ltr">&lrm;mcpx add&lrm;</code> یا <code dir="ltr">&lrm;mcpx list&lrm;</code> را به‌عنوان کانکتور MCP از راه دور در چت هوش مصنوعی وارد کنید:

- آدرس اندپوینت: <code dir="ltr">&lrm;https://&lt;your-tailnet-host&gt;/mcp/&lt;slug&gt;&lrm;</code>
- احراز هویت: هدر <code dir="ltr">&lrm;Authorization: Bearer &lt;token&gt;&lrm;</code>، هدر <code dir="ltr">&lrm;X-API-Key&lrm;</code> یا جریان OAuth 2.1

بعد از اتصال، چت شما می‌تواند فایل‌های پروژه را بخواند و ویرایش کند، در کد جستجو کند، <code dir="ltr">&lrm;git diff&lrm;</code> بگیرد و تست‌ها و دستورات مجاز مثل <code dir="ltr">&lrm;php artisan test&lrm;</code>، <code dir="ltr">&lrm;npm test&lrm;</code> یا <code dir="ltr">&lrm;pytest&lrm;</code> را اجرا کند.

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

- **کاربران ویندوز همراه با WSL:** پکیج <code dir="ltr">&lrm;@mehrh/mcpx&lrm;</code> را فقط یک بار به‌صورت سراسری روی ویندوز نصب کنید و داخل WSL نسخه دوم نصب نکنید. پروژه‌های WSL را از ویندوز با فلگ <code dir="ltr">&lrm;--wsl&lrm;</code> ثبت کنید.
- **کاربران لینوکس یا WSL مستقل:** پکیج را داخل همان محیط لینوکس نصب کرده و پروژه‌ها را مستقیم با <code dir="ltr">&lrm;mcpx add .&lrm;</code> اضافه کنید.
- **نکته تداخل PATH در WSL:** چون WSL به‌صورت پیش‌فرض مسیر <code dir="ltr">&lrm;PATH&lrm;</code> ویندوز را می‌خواند، ممکن است شیم ویندوزی <code dir="ltr">&lrm;mcpx&lrm;</code> داخل شل WSL دیده شود. هنگام مدیریت هاب ویندوزی، دستورات را در PowerShell یا CMD اجرا کنید. ابزار در WSL 2 هر دو باینری <code dir="ltr">&lrm;tailscale&lrm;</code> و <code dir="ltr">&lrm;tailscale.exe&lrm;</code> را خودکار تشخیص می‌دهد.

---

## حالت‌های دسترسی

مقدار <code dir="ltr">&lrm;mode&lrm;</code> در فایل <code dir="ltr">&lrm;~/.mcpx/config.json&lrm;</code> مشخص می‌کند هاب چطور در دسترس باشد:

| حالت | توضیح | احراز هویت |
| --- | --- | --- |
| <code dir="ltr">&lrm;tailscale&lrm;</code> | پیش‌فرض و روش اصلی. انتشار روی HTTPS عمومی با Tailscale Funnel روی پورت‌های ۴۴۳، ۸۴۴۳ یا ۱۰۰۰۰. | الزامی و فعال |
| <code dir="ltr">&lrm;local&lrm;</code> | فقط روی لوکال‌هاست برای تست داخلی روی سیستم خودتان. | فعال (قابل تنظیم) |
| <code dir="ltr">&lrm;custom&lrm;</code> | پیشرفته: اجرا پشت ریورس‌پروکسی اختصاصی مثل Nginx، Caddy یا Cloudflare Tunnel. | الزامی و فعال |

---

## تنظیمات پروکسی خروجی

حالت پیش‌فرض اتصال مستقیم (<code dir="ltr">&lrm;none&lrm;</code>) است و به متغیرهای محیطی پروکسی سیستم (<code dir="ltr">&lrm;HTTPS_PROXY&lrm;</code>، <code dir="ltr">&lrm;HTTP_PROXY&lrm;</code> و <code dir="ltr">&lrm;ALL_PROXY&lrm;</code>) احترام می‌گذارد.

| مقدار | رفتار |
| --- | --- |
| <code dir="ltr">&lrm;none&lrm;</code> | پیش‌فرض. اتصال مستقیم و احترام به متغیر پروکسی سیستم در صورت تنظیم بودن. |
| <code dir="ltr">&lrm;http://127.0.0.1:PORT&lrm;</code> | استفاده صریح از پروکسی HTTP (نام کاربری و رمز در لاگ‌ها مخفی می‌شوند). |
| <code dir="ltr">&lrm;auto&lrm;</code> | فقط با فعال‌سازی کاربر: پورت‌های رایج لوکال (۱۰۸۰۸، ۷۸۹۰ و ۲۰۸۰) را بررسی می‌کند. |

</div>

```bash
mcpx config --proxy none
mcpx config --proxy auto
mcpx config --proxy http://127.0.0.1:8080
```

<div dir="rtl">

در زمان اجرا، منبع دقیق پروکسی مؤثر به‌صورت شفاف چاپ می‌شود. دستور <code dir="ltr">&lrm;mcpx doctor&lrm;</code> نیز اتصال HTTPS خود Node را جدا از وضعیت <code dir="ltr">&lrm;tailscaled&lrm;</code> تست می‌کند.

---

## مرجع دستورات

| دستور | کاربرد |
| --- | --- |
| <code dir="ltr">&lrm;mcpx init&lrm;</code> | ویزارد راه‌اندازی اولیه کانفیگ، پروکسی و بررسی Tailscale |
| <code dir="ltr">&lrm;mcpx doctor&lrm;</code> | بررسی Node، کانفیگ، پرمیشن کلیدها، اتصال اینترنت، Tailscale و سلامت هاب |
| <code dir="ltr">&lrm;mcpx add [dir]&lrm;</code> | ثبت پروژه جدید با پشتیبانی از نام دلخواه، WSL، پروفایل، سطح دسترسی و انقضا |
| <code dir="ltr">&lrm;mcpx list [--json]&lrm;</code> | نمایش لیست اندپوینت‌های ثبت‌شده بدون نمایش توکن خام |
| <code dir="ltr">&lrm;mcpx pause &lt;slug&gt;&lrm;</code> | مسدودسازی موقت یک اندپوینت |
| <code dir="ltr">&lrm;mcpx resume &lt;slug&gt;&lrm;</code> | فعال‌سازی مجدد اندپوینت متوقف‌شده |
| <code dir="ltr">&lrm;mcpx rotate &lt;slug&gt;&lrm;</code> | ساخت توکن جدید و ابطال فوری توکن قبلی |
| <code dir="ltr">&lrm;mcpx remove &lt;slug&gt;&lrm;</code> | حذف اندپوینت از رجیستری |
| <code dir="ltr">&lrm;mcpx config&lrm;</code> | تغییر پورت، حالت اجرا، آدرس عمومی و پروکسی |
| <code dir="ltr">&lrm;mcpx status&lrm;</code> | نمایش حالت، پروکسی، وضعیت Tailscale، آدرس عمومی و تعداد اندپوینت‌ها |
| <code dir="ltr">&lrm;mcpx up&lrm;</code> | اجرای هاب و فعال‌سازی Tailscale Funnel |
| <code dir="ltr">&lrm;mcpx down&lrm;</code> | بستن دسترسی عمومی Tailscale Funnel |
| <code dir="ltr">&lrm;mcpx start&lrm;</code> | اجرای فقط لوکال هاب بدون تغییر در Tailscale |
| <code dir="ltr">&lrm;mcpx logs [slug]&lrm;</code> | نمایش آخرین رکوردهای لاگ رویدادها |
| <code dir="ltr">&lrm;mcpx help [command]&lrm;</code> | نمایش راهنمای کوتاه یا فلگ‌های یک دستور خاص |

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

- **احراز هویت پیش‌فرض:** دستور <code dir="ltr">&lrm;mcpx up&lrm;</code> در صورت غیرفعال بودن احراز هویت اجازه باز کردن Funnel را نمی‌دهد. توکن‌ها با SHA-256 هش و با <code dir="ltr">&lrm;timingSafeEqual&lrm;</code> بررسی می‌شوند و استاندارد OAuth 2.1 نیز فعال است.
- **حداقل دسترسی:** تا جای ممکن از دسترسی <code dir="ltr">&lrm;read&lrm;</code> یا <code dir="ltr">&lrm;read,write&lrm;</code> استفاده کنید و برای دسترسی‌های موقت از فلگ <code dir="ltr">&lrm;--ttl&lrm;</code> بهره ببرید.
- **محافظت از اطلاعات حساس:** هرگز توکن‌ها و فایل‌های <code dir="ltr">&lrm;~/.mcpx/config.json&lrm;</code>، <code dir="ltr">&lrm;~/.mcpx/registry.json&lrm;</code>، <code dir="ltr">&lrm;~/.mcpx/oauth.json&lrm;</code> یا محتوای پوشه <code dir="ltr">&lrm;~/.mcpx/secrets/&lrm;</code> را منتشر نکنید. در صورت افشای توکن بلافاصله <code dir="ltr">&lrm;mcpx rotate&lrm;</code>، <code dir="ltr">&lrm;mcpx pause&lrm;</code> یا <code dir="ltr">&lrm;mcpx down&lrm;</code> را اجرا کنید.
- **سندباکس فایل‌سیستم:** ریشه درایوها و WSL، پوشه تنظیمات و پکیج، مسیرهای مطلق، خروج از ریشه با <code dir="ltr">&lrm;..&lrm;</code> یا symlink، پوشه <code dir="ltr">&lrm;.git/&lrm;</code>، فایل‌های محیطی <code dir="ltr">&lrm;.env&lrm;</code> (به‌جز نمونه‌ها)، کلیدهای SSH و پسوندهای <code dir="ltr">&lrm;.pem&lrm;</code>، <code dir="ltr">&lrm;.key&lrm;</code>، <code dir="ltr">&lrm;.pfx&lrm;</code>، <code dir="ltr">&lrm;.p12&lrm;</code>، <code dir="ltr">&lrm;.jks&lrm;</code> و <code dir="ltr">&lrm;.sqlite&lrm;</code> مسدود هستند.
- **حذف ایمن:** ابزار <code dir="ltr">&lrm;delete_file&lrm;</code> به جای حذف دائمی، فایل را به پوشه <code dir="ltr">&lrm;~/.mcpx/.trash/&lrm;</code> منتقل می‌کند.
- **کنترل ترمینال و نرخ درخواست:** دستورات با <code dir="ltr">&lrm;shell: false&lrm;</code>، بدون ارث‌بری متغیرهای محیطی اضافه و بر اساس لیست مجاز اجرا می‌شوند. محدودیت پیش‌فرض ۱۲۰ درخواست در دقیقه و ثبت کامل رویدادها در <code dir="ltr">&lrm;~/.mcpx/logs/audit.jsonl&lrm;</code> فعال است.

---

## عیب‌یابی

- ابتدا <code dir="ltr">&lrm;mcpx doctor&lrm;</code> را اجرا کنید تا مشکل شبکه خروجی Node از وضعیت <code dir="ltr">&lrm;tailscaled&lrm;</code> تفکیک شود.
- اگر اتصال مستقیم پشت پروکسی تایم‌اوت می‌خورد، مقدار <code dir="ltr">&lrm;proxy&lrm;</code> را روی آدرس دستی یا <code dir="ltr">&lrm;auto&lrm;</code> قرار دهید.
- نمایش پیام <code dir="ltr">&lrm;Method not allowed&lrm;</code> در مرورگر روی <code dir="ltr">&lrm;/mcp/&lt;slug&gt;&lrm;</code> طبیعی است، چون MCP با درخواست <code dir="ltr">&lrm;POST&lrm;</code> کار می‌کند؛ در مرورگر مسیر <code dir="ltr">&lrm;/health&lrm;</code> را تست کنید.
- اگر Tailscale در WSL 2 پیدا نشد، می‌توانید مسیر آن را با متغیر <code dir="ltr">&lrm;MCPX_TAILSCALE_BIN&lrm;</code> یا فیلد <code dir="ltr">&lrm;tailscale.binaryPath&lrm;</code> مشخص کنید.
- برای بررسی درخواست‌های ردشده از <code dir="ltr">&lrm;mcpx logs &lt;slug&gt;&lrm;</code> استفاده کنید.

نمونه کامل فایل تنظیمات در [config.example.json](../config.example.json) موجود است.

---

## لایسنس

MIT © [mehrh](../LICENSE)

</div>
