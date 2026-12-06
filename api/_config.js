// KONFIGURASI SERVER (tidak pernah dikirim ke browser).
// Environment Variable di Vercel dengan nama yang sama akan MENGGANTIKAN nilai di sini.
// API key TIDAK disimpan di file ini (GitHub memblokir file berisi key).
// Isi key lewat Vercel > Settings > Environment Variables dengan nama: CHAT_API_KEY
module.exports = {
  CHAT_PROVIDER: 'openai',
  CHAT_BASE_URL: 'https://api.groq.com/openai/v1',
  CHAT_MODEL: 'llama-3.3-70b-versatile',
  CHAT_SECRET: '7467cc516541da327567e5548eba0fffc00f393225a8db5fec7e39b519be95db',
};
