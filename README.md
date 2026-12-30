# FreeMovie Stream Proxy

پروکسی سبک و متن‌باز روی **Cloudflare Workers** برای پخش لینک‌های ویدیویی `http://` و سرورهای بدون CORS داخل پلیر تحت وب **فیری مووی** (`https://freemovieir.github.io/player/`).

## امکانات
- رفع خطای **Mixed Content** (تبدیل استریم `http://` به `https://` از طریق Cloudflare).
- اضافه کردن هدرهای **CORS** برای `<video>` و درخواست‌های `Range`.
- پشتیبانی کامل از `206 Partial Content` و **Seek** سریع روی ویدیو.
- اصلاح `Content-Type` برای فایل‌هایی که سرور به‌صورت `application/octet-stream` برمی‌گرداند (`.mkv`, `.mp4`, `.webm`, `.m3u8`).
- محافظت در برابر **SSRF** (مسدودسازی IPهای داخلی/خصوصی و بررسی هر redirect).
- محدودسازی دسترسی به دامنه‌های مجاز (`ALLOWED_ORIGINS`).
- لاگ‌برداری و Trace در Cloudflare Observability.

## استفاده

```text
GET /health
GET /proxy?url=<ENCODED_HTTP_OR_HTTPS_VIDEO_URL>
```

## تست و دیپلوی

```bash
npm test
npx wrangler deploy
```

## متغیرهای محیطی (`wrangler.jsonc`)

- `ALLOWED_ORIGINS`: لیست دامنه‌های مجاز جداشده با کاما (پیش‌فرض: `https://freemovieir.github.io,http://127.0.0.1:8080,http://localhost:8080`).

## مجوز
MIT
