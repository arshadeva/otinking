# .OTINK — Toko Domain

Struktur:
- index.html        → seluruh frontend (SPA)
- api/check.js      → serverless function cek domain (RDAP + fallback DNS)
- api/dns.js        → serverless function Cek DNS (NS, IP, propagasi, SSL, DNSSEC, SPF/DMARC/CAA)
- assets/           → maskot, logo, QRIS
- vercel.json

Deploy: push folder ini ke GitHub → Import di Vercel (Framework: Other, tanpa build command), atau `vercel --prod`.
Ganti nomor admin: variabel ADMIN_WA di index.html (format 62xxxxxxxxxxx).

Jam operasional (WIB): ubah variabel HOURS di index.html (wd = Senin-Jumat, we = Sabtu-Minggu).

## Live chat Uta (AI)
- Frontend: bubble chat di index.html. API key TIDAK ada di frontend.
- api/chat.js  → endpoint aman (token HMAC, cek origin, rate limit, validasi & sanitasi input, filter bocor prompt).
- api/_sop.js  → kepribadian & SOP Uta (server only). Ubah harga di sini juga kalau ubah TLDS di index.html.
Konfigurasi: api/_config.js sudah terisi (provider Groq, model, secret). SATU-SATUNYA yang wajib kamu isi: Environment Variable CHAT_API_KEY di Vercel (key Groq).
- CHAT_API_KEY   (wajib) API key AI
- CHAT_SECRET    (wajib) string acak >= 32 karakter, contoh hasil: openssl rand -hex 32
- CHAT_MODEL     (opsional) default claude-haiku-5-5
- CHAT_PROVIDER  (opsional) anthropic (default) atau openai (Groq/OpenRouter/dll, wajib isi CHAT_BASE_URL & CHAT_MODEL)
- UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN (disarankan, gratis) agar rate limit akurat
- CHAT_DAILY_CAP (opsional) batas pesan/hari, default 3000
