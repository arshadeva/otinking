// /api/check?domain=contoh.my.id
// Cek ketersediaan domain lewat RDAP (PANDI untuk .id, Verisign untuk .com).
// Kalau RDAP gagal/limit, fallback ke DNS-over-HTTPS (dns.google) sebagai perkiraan.

const SUFFIXES = [
  'co.id', 'or.id', 'ac.id', 'sch.id', 'ponpes.id',
  'web.id', 'biz.id', 'my.id', 'ai.id', 'id', 'com',
];

const RDAP_BASE = {
  id: 'https://rdap.pandi.id/rdap/domain/',
  com: 'https://rdap.verisign.com/com/v1/domain/',
};

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function splitDomain(domain) {
  const d = domain.toLowerCase().trim();
  // cocokkan suffix terpanjang dulu
  const sorted = [...SUFFIXES].sort((a, b) => b.length - a.length);
  for (const s of sorted) {
    if (d.endsWith('.' + s)) {
      const label = d.slice(0, -(s.length + 1));
      if (LABEL_RE.test(label)) return { label, suffix: s };
    }
  }
  return null;
}

async function fetchJson(url, ms = 6000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/rdap+json, application/json' },
      redirect: 'follow',
    });
    let body = null;
    try { body = await r.json(); } catch (_) { /* bukan JSON */ }
    return { status: r.status, body };
  } finally {
    clearTimeout(t);
  }
}

function vcardName(entity) {
  try {
    const arr = entity.vcardArray && entity.vcardArray[1];
    if (!arr) return null;
    const fn = arr.find((x) => x[0] === 'fn');
    const org = arr.find((x) => x[0] === 'org');
    const v = (fn && fn[3]) || (org && org[3]);
    if (!v) return null;
    const s = Array.isArray(v) ? v.join(' ') : String(v);
    if (/redacted|privacy|withheld|not disclosed|data protected/i.test(s)) return null;
    return s.trim() || null;
  } catch (_) {
    return null;
  }
}

function parseRdap(body) {
  const out = { registrar: null, registrant: null, created: null, expires: null, nameservers: [], statuses: [] };
  if (!body || typeof body !== 'object') return out;
  const walk = (ents) => {
    for (const e of ents || []) {
      const roles = e.roles || [];
      if (roles.includes('registrar') && !out.registrar) out.registrar = vcardName(e);
      if (roles.includes('registrant') && !out.registrant) out.registrant = vcardName(e);
      if (e.entities) walk(e.entities);
    }
  };
  walk(body.entities);
  for (const ev of body.events || []) {
    if (ev.eventAction === 'registration') out.created = ev.eventDate;
    if (ev.eventAction === 'expiration') out.expires = ev.eventDate;
  }
  out.nameservers = (body.nameservers || []).map((n) => (n.ldhName || '').toLowerCase()).filter(Boolean);
  out.statuses = body.status || [];
  return out;
}

async function viaRdap(domain, suffix) {
  const tld = suffix === 'com' ? 'com' : 'id';
  const { status, body } = await fetchJson(RDAP_BASE[tld] + encodeURIComponent(domain));
  if (status === 404) return { status: 'available', source: 'rdap' };
  if (status === 200) return { status: 'registered', source: 'rdap', ...parseRdap(body) };
  throw new Error('rdap_' + status);
}

async function viaDns(domain) {
  const { body } = await fetchJson(
    'https://dns.google/resolve?type=NS&name=' + encodeURIComponent(domain),
    5000
  );
  if (!body) throw new Error('dns_fail');
  if (body.Status === 3) return { status: 'available', source: 'dns', approx: true };
  if (body.Answer && body.Answer.length) return { status: 'registered', source: 'dns', approx: true };
  return { status: 'unknown', source: 'dns', approx: true };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const domain = String((req.query && req.query.domain) || '').toLowerCase().trim();
  if (!domain || domain.length > 253 || !splitDomain(domain)) {
    res.status(400).json({ error: 'invalid_domain' });
    return;
  }
  const { suffix } = splitDomain(domain);
  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=120');

  try {
    const r = await viaRdap(domain, suffix);
    res.status(200).json({ domain, ...r });
    return;
  } catch (_) {
    /* lanjut ke fallback */
  }
  try {
    const r = await viaDns(domain);
    res.status(200).json({ domain, ...r });
  } catch (_) {
    res.status(200).json({ domain, status: 'unknown', source: 'none' });
  }
};
