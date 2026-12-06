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
