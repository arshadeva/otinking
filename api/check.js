// Cek ketersediaan domain: gabungan RDAP (rdap.org) + DNS-over-HTTPS (dns.google), tanpa API key.
const OK = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.(com|id|co\.id|my\.id|web\.id|or\.id)$/;
const t = (u) => fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(7000), headers: { accept: 'application/json' } });
module.exports = async (req, res) => {
  const d = String((req.query && req.query.d) || '').toLowerCase();
  if (!OK.test(d)) return res.status(400).json({ error: 'Nama domain tidak valid' });
  let rdap = 'unknown', dns = 'unknown';
  await Promise.all([
    t('https://rdap.org/domain/' + d).then((r) => { rdap = r.status === 200 ? 'taken' : r.status === 404 ? 'free' : 'unknown'; }).catch(() => {}),
    t('https://dns.google/resolve?name=' + d + '&type=NS').then((r) => r.json()).then((j) => {
      dns = j.Status === 3 ? 'free' : j.Status === 0 ? 'taken' : 'unknown';
    }).catch(() => {}),
  ]);
  let status = 'unknown';
  if (rdap === 'taken' || dns === 'taken') status = 'taken';
  else if (rdap === 'free' || dns === 'free') status = 'available';
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
  res.status(200).json({ domain: d, status });
};
