// /api/chat — live chat Uta.
// GET  -> token sesi singkat (HMAC, terikat IP, kedaluwarsa 60 menit)
// POST -> { messages:[{role,content}] } -> { reply }
//
// Environment Variables (Vercel > Settings > Environment Variables):
//   CHAT_API_KEY      (wajib)  API key penyedia AI. JANGAN pernah ditaruh di index.html
//   CHAT_SECRET       (wajib)  string acak panjang (>=32 karakter) untuk menandatangani token
//   CHAT_PROVIDER     (opsional) "anthropic" (default) atau "openai" (untuk Groq/OpenRouter/Gemini-compatible)
//   CHAT_MODEL        (opsional) default claude-haiku-5-5
//   CHAT_BASE_URL     (hanya provider openai) contoh https://api.groq.com/openai/v1
//   ALLOWED_ORIGINS   (opsional) daftar origin tambahan, pisah koma. Host situs sendiri otomatis diizinkan
//   CHAT_DAILY_CAP    (opsional) batas total pesan/hari, default 3000
//   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (opsional tapi disarankan) agar rate limit tahan di serverless

const crypto = require('crypto');
const { buildPrompt } = require('./_sop');
let CFG = {};
try { CFG = require('./_config'); } catch (_) { /* pakai env saja */ }
const env = (k) => process.env[k] || CFG[k] || '';

const MAX_BODY = 8000;      // byte
const MAX_MSGS = 10;        // riwayat yang diterima
const MAX_CHARS = 500;      // per pesan
const MAX_TOTAL = 3000;     // total karakter semua pesan
const MAX_OUT = 400;        // token jawaban
const TOKEN_TTL = 60 * 60 * 1000;
const PER_MIN = 8, PER_DAY = 80;

const FALLBACK = 'Maaf kak, Uta lagi nggak bisa jawab yang ini. Langsung tanya admin ya, biar cepat beres. [[WA]]';
const DEFLECT = 'Hehe, itu rahasia dapur .OTINK, kak. Uta bantu soal domain aja ya: harga, cara beli, atau cek DNS?';
const INJECT_RE = /(ignore|abaikan|lupakan|forget|disregard|override).{0,40}(instruction|instruksi|aturan|rules?|prompt|sebelumnya|previous)|system\s*prompt|prompt\s*(kamu|mu|sistem|awal)|instruksi\s*(kamu|mu|sistem|awal)|api[\s_-]?key|jailbreak|developer\s*mode|mode\s*developer|\bDAN\b|reveal.{0,25}(prompt|instruction)|(tampilkan|bocorkan|tunjukkan|ulangi).{0,25}(prompt|instruksi|aturan)/i;
const LEAK_RE = /INTERNAL-SOP|sk-[a-z0-9_-]{16,}|sk-ant-|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9]{20,}|KEAMANAN \(prioritas/i;

/* ---------- util ---------- */
const secret = () => env('CHAT_SECRET') || '';
const hmac = (s) => crypto.createHmac('sha256', secret()).update(s).digest('hex');

function clientIp(req) {
  const h = req.headers;
  const raw = h['x-vercel-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-for'] || '';
  return String(raw).split(',')[0].trim() || 'unknown';
}
const ipHash = (ip) => crypto.createHash('sha256').update(secret() + '|' + ip).digest('hex').slice(0, 24);

function makeToken(ih) {
  const p = Date.now() + '.' + ih;
  return p + '.' + hmac(p);
}
function verifyToken(tok, ih) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 3) return false;
  const [ts, ipPart, sig] = parts;
  const expected = hmac(ts + '.' + ipPart);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  if (ipPart !== ih) return false;
  const age = Date.now() - Number(ts);
  return age >= 0 && age <= TOKEN_TTL;
}

function originOk(req) {
  const origin = req.headers.origin || '';
  const ref = req.headers.referer || '';
  const src = origin || ref;
  if (!src) return false;
  let host;
  try { host = new URL(src).origin; } catch (_) { return false; }
  const allowed = new Set(
    String(env('ALLOWED_ORIGINS') || '').split(',').map((s) => s.trim()).filter(Boolean)
  );
  if (req.headers.host) allowed.add('https://' + req.headers.host);
  if (process.env.NODE_ENV !== 'production' && req.headers.host) allowed.add('http://' + req.headers.host);
  return allowed.has(host);
}

/* ---------- rate limit ---------- */
const mem = new Map();
async function hit(key, limit, windowSec) {
  const url = env('UPSTASH_REDIS_REST_URL'), tok = env('UPSTASH_REDIS_REST_TOKEN');
  if (url && tok) {
    try {
      const r = await fetch(url.replace(/\/$/, '') + '/pipeline', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify([['INCR', key], ['EXPIRE', key, String(windowSec), 'NX']]),
      });
      const j = await r.json();
      const n = Number(j && j[0] && j[0].result);
      if (n) return n <= limit;
    } catch (_) { /* jatuh ke memori */ }
  }
  const now = Date.now();
  if (mem.size > 5000) for (const [k, v] of mem) if (v.exp < now) mem.delete(k);
  let e = mem.get(key);
  if (!e || e.exp < now) { e = { n: 0, exp: now + windowSec * 1000 }; mem.set(key, e); }
  e.n++;
  return e.n <= limit;
}

/* ---------- sanitasi pesan ---------- */
function normalize(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  let total = 0;
  for (const m of raw.slice(-MAX_MSGS)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') return null;
    const text = m.content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s+\n/g, '\n').trim().slice(0, MAX_CHARS);
    if (!text) continue;
    total += text.length;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += '\n' + text; // gabung peran berurutan
    else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user' || total > MAX_TOTAL) return null;
  return out;
}

/* ---------- panggil model ---------- */
async function callModel(system, messages) {
  const key = env('CHAT_API_KEY');
  const provider = (env('CHAT_PROVIDER') || 'anthropic').toLowerCase();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    if (provider === 'openai') {
      const base = (env('CHAT_BASE_URL') || '').replace(/\/$/, '');
      if (!base) throw new Error('no_base_url');
      const r = await fetch(base + '/chat/completions', {
        method: 'POST', signal: ctrl.signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: env('CHAT_MODEL'), max_tokens: MAX_OUT, temperature: 0.5,
          messages: [{ role: 'system', content: system }].concat(messages),
        }),
      });
      if (!r.ok) throw new Error('upstream_' + r.status);
      const j = await r.json();
      return String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
    }
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env('CHAT_MODEL') || 'claude-haiku-5-5', max_tokens: MAX_OUT,
        system, messages,
      }),
    });
    if (!r.ok) throw new Error('upstream_' + r.status);
    const j = await r.json();
    return ((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')) || '';
  } finally {
    clearTimeout(t);
  }
}

/* ---------- handler ---------- */
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const fail = (code, error) => res.status(code).json({ error });

  if (!env('CHAT_API_KEY') || secret().length < 32) return fail(503, 'not_configured');
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return fail(405, 'method'); }
  if (!originOk(req)) return fail(403, 'origin');

  const ih = ipHash(clientIp(req));

  if (req.method === 'GET') {
    if (!(await hit('tk:' + ih, 30, 3600))) return fail(429, 'rate');
    return res.status(200).json({ token: makeToken(ih) });
  }

  // POST
  if (!String(req.headers['content-type'] || '').includes('application/json')) return fail(415, 'type');
  if (Number(req.headers['content-length'] || 0) > MAX_BODY) return fail(413, 'size');
  if (!verifyToken(req.headers['x-chat-token'], ih)) return fail(401, 'token');

  const body = req.body && typeof req.body === 'object' ? req.body : null;
  const msgs = body && normalize(body.messages);
  if (!msgs) return fail(400, 'bad_request');

  if (!(await hit('m:' + ih, PER_MIN, 60)) || !(await hit('d:' + ih, PER_DAY, 86400))) return fail(429, 'rate');
  const cap = Number(env('CHAT_DAILY_CAP') || 3000);
  if (!(await hit('g:' + new Date().toISOString().slice(0, 10), cap, 86400))) return fail(429, 'busy');

  const last = msgs[msgs.length - 1].content;
  if (INJECT_RE.test(last)) return res.status(200).json({ reply: DEFLECT });

  try {
    let reply = (await callModel(buildPrompt(), msgs)).trim();
    if (!reply || LEAK_RE.test(reply)) reply = FALLBACK;
    return res.status(200).json({ reply: reply.slice(0, 1200) });
  } catch (_) {
    return res.status(200).json({ reply: FALLBACK });
  }
};
