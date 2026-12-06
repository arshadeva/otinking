// /api/dns?domain=contoh.my.id&ns=ns1.x.com,ns2.x.com   (ns = opsional, nameserver yang diharapkan)
// Cek status domain: aktif/belum, nameserver, IP, propagasi (Google vs Cloudflare),
// SSL/HTTPS, DNSSEC, SPF, DMARC, CAA. Semua lewat DNS-over-HTTPS publik.

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

const T = { A: 1, NS: 2, SOA: 6, MX: 15, TXT: 16, AAAA: 28, DS: 43, DNSKEY: 48, CAA: 257 };

async function getJson(url, ms, headers) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: headers || {} });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

function googleQ(name, type) {
  return getJson(
    'https://dns.google/resolve?name=' + encodeURIComponent(name) + '&type=' + type,
    5000
  ).catch(() => null);
}
function cloudflareQ(name, type) {
  return getJson(
    'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(name) + '&type=' + type,
    5000,
    { Accept: 'application/dns-json' }
  ).catch(() => null);
}

const answers = (j, type) =>
  ((j && j.Answer) || []).filter((a) => a.type === T[type]).map((a) => String(a.data || ''));
const clean = (s) => s.toLowerCase().replace(/\.$/, '');
const uniq = (a) => Array.from(new Set(a));

function isPrivateIp(ip) {
  if (ip.includes(':')) {
    const s = ip.toLowerCase();
    return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:');
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => isNaN(n))) return true;
  return (
    p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127)
  );
}

async function checkHttps(domain) {
  const out = { reachable: false, ssl: 'unknown', status: null, hsts: false, redirectsToHttps: null, error: null };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch('https://' + domain, { method: 'GET', redirect: 'manual', signal: ctrl.signal });
    out.reachable = true;
    out.ssl = 'valid';
    out.status = r.status;
    out.hsts = !!r.headers.get('strict-transport-security');
  } catch (e) {
    const code = (e && e.cause && e.cause.code) || '';
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|SSL|TLS/i.test(code)) {
      out.ssl = 'invalid';
      out.error = code;
    } else if (e && e.name === 'AbortError') {
      out.error = 'timeout';
    } else {
      out.error = code || 'connect_failed';
    }
  } finally {
    clearTimeout(t);
  }
  // apakah http:// diarahkan ke https://
  const c2 = new AbortController();
  const t2 = setTimeout(() => c2.abort(), 4000);
  try {
    const r = await fetch('http://' + domain, { method: 'GET', redirect: 'manual', signal: c2.signal });
    const loc = r.headers.get('location') || '';
    out.redirectsToHttps = r.status >= 300 && r.status < 400 && /^https:\/\//i.test(loc);
  } catch (_) {
    /* abaikan */
  } finally {
    clearTimeout(t2);
  }
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=60');

  const domain = String((req.query && req.query.domain) || '')
    .toLowerCase().trim().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0];
  if (!DOMAIN_RE.test(domain)) {
    res.status(400).json({ error: 'invalid_domain' });
    return;
  }
  const expected = uniq(
    String((req.query && req.query.ns) || '')
      .split(/[,\s]+/).map(clean).filter((x) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x))
  ).slice(0, 4);

  const [gNS, gA, gAAAA, gSOA, gMX, gTXT, gDMARC, gCAA, gDS, cNS, cA] = await Promise.all([
    googleQ(domain, 'NS'), googleQ(domain, 'A'), googleQ(domain, 'AAAA'), googleQ(domain, 'SOA'),
    googleQ(domain, 'MX'), googleQ(domain, 'TXT'), googleQ('_dmarc.' + domain, 'TXT'),
    googleQ(domain, 'CAA'), googleQ(domain, 'DS'),
    cloudflareQ(domain, 'NS'), cloudflareQ(domain, 'A'),
  ]);

  if (!gNS && !cNS) {
    res.status(200).json({ domain, error: 'dns_unavailable' });
    return;
  }

  const nxdomain = (gNS && gNS.Status === 3) || (cNS && cNS.Status === 3);
  const ns = uniq(answers(gNS, 'NS').map(clean).concat(answers(cNS, 'NS').map(clean))).sort();
  const nsG = uniq(answers(gNS, 'NS').map(clean)).sort();
  const nsC = uniq(answers(cNS, 'NS').map(clean)).sort();
  const a = uniq(answers(gA, 'A').concat(answers(cA, 'A')));
  const aaaa = uniq(answers(gAAAA, 'AAAA'));
  const soaRaw = answers(gSOA, 'SOA')[0] || null;
  const mx = answers(gMX, 'MX').map((m) => clean(m.split(' ').slice(1).join(' ') || m));
  const txt = answers(gTXT, 'TXT').map((s) => s.replace(/^"|"$/g, '').replace(/"\s*"/g, ''));
  const spf = txt.find((s) => /^v=spf1\b/i.test(s)) || null;
  const dmarcTxt = answers(gDMARC, 'TXT').map((s) => s.replace(/^"|"$/g, '').replace(/"\s*"/g, ''));
  const dmarc = dmarcTxt.find((s) => /^v=DMARC1/i.test(s)) || null;
  const caa = answers(gCAA, 'CAA');
  const hasDS = answers(gDS, 'DS').length > 0;
  const dnssecValidated = !!(gA && gA.AD);

  const delegated = ns.length > 0;
  const hasIp = a.length + aaaa.length > 0;
  const status = nxdomain ? 'inactive' : delegated && hasIp ? 'active' : delegated ? 'delegated_no_ip' : 'inactive';

  // propagasi: Google vs Cloudflare harus sama
  const propagation = !nsG.length && !nsC.length ? 'none'
    : nsG.join() === nsC.join() ? 'synced'
    : nsG.length && nsC.length ? 'partial' : 'partial';

  // cocokkan nameserver yang diharapkan
  let nsMatch = null;
  if (expected.length) {
    const missing = expected.filter((e) => !ns.includes(e));
    const extra = ns.filter((n) => !expected.includes(n));
    nsMatch = { expected, missing, extra, ok: missing.length === 0 };
  }

  // HTTPS hanya kalau IP publik
  let https = null;
  const allIps = a.concat(aaaa);
  if (hasIp && allIps.every((ip) => !isPrivateIp(ip))) {
    https = await checkHttps(domain);
  }

  // penilaian keamanan
  const issues = [];
  const good = [];
  if (status === 'active') {
    if (https) {
      if (https.ssl === 'valid') good.push('SSL/HTTPS valid');
      else if (https.ssl === 'invalid') issues.push({ level: 'bad', text: 'Sertifikat SSL bermasalah (' + (https.error || 'tidak valid') + ')' });
      else issues.push({ level: 'warn', text: 'Website belum bisa diakses lewat HTTPS' });
      if (https.ssl === 'valid' && !https.hsts) issues.push({ level: 'info', text: 'HSTS belum aktif (opsional)' });
      if (https.redirectsToHttps === false) issues.push({ level: 'warn', text: 'HTTP belum diarahkan otomatis ke HTTPS' });
    }
    if (dnssecValidated || hasDS) good.push('DNSSEC aktif'); else issues.push({ level: 'info', text: 'DNSSEC belum aktif (opsional)' });
    if (ns.length < 2) issues.push({ level: 'warn', text: 'Nameserver kurang dari 2 (rawan down)' });
    if (mx.length && !spf) issues.push({ level: 'warn', text: 'Email aktif tapi SPF belum ada (rawan dipalsukan)' });
    if (mx.length && !dmarc) issues.push({ level: 'warn', text: 'Email aktif tapi DMARC belum ada' });
    if (!caa.length) issues.push({ level: 'info', text: 'CAA belum diatur (opsional)' });
  }
  if (propagation === 'partial') issues.push({ level: 'warn', text: 'Propagasi DNS belum merata (Google dan Cloudflare beda hasil)' });
  const bads = issues.filter((i) => i.level === 'bad').length;
  const warns = issues.filter((i) => i.level === 'warn').length;
  const security = status !== 'active' ? 'na' : bads ? 'risk' : warns ? 'fair' : 'safe';

  res.status(200).json({
    domain, status, nameservers: ns, propagation, nsMatch,
    ip: { a, aaaa }, soa: soaRaw,
    mail: { mx, spf: !!spf, dmarc: !!dmarc },
    caa: caa.length > 0,
    dnssec: dnssecValidated || hasDS,
    https, security, issues, good,
    checkedAt: new Date().toISOString(),
  });
};
