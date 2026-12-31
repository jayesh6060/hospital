const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KAGGLE_API_BASE = 'https://www.kaggle.com/api/v1';

function stripQuotes(val) {
  const s = String(val || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function readLocalKaggleJson() {
  try {
    const file = path.join(os.homedir(), '.kaggle', 'kaggle.json');
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.username && parsed.key) {
      return { username: String(parsed.username).trim(), key: String(parsed.key).trim() };
    }
  } catch {
    // ignore missing or inaccessible ~/.kaggle/kaggle.json
  }
  return null;
}

function resolveKaggleAuth() {
  const rawToken = stripQuotes(process.env.KAGGLE_API_TOKEN);
  const envUser = stripQuotes(process.env.KAGGLE_USERNAME);
  const envKey = stripQuotes(process.env.KAGGLE_KEY);

  if (rawToken) {
    if (/^Bearer\s+/i.test(rawToken)) {
      const bare = rawToken.replace(/^Bearer\s+/i, '').trim();
      return { header: `Bearer ${bare}`, display: bare, mode: 'bearer' };
    }
    if (/^Basic\s+/i.test(rawToken)) {
      const bare = rawToken.replace(/^Basic\s+/i, '').trim();
      return { header: `Basic ${bare}`, display: bare, mode: 'basic' };
    }
    if (rawToken.startsWith('{')) {
      try {
        const obj = JSON.parse(rawToken);
        if (obj && obj.username && obj.key) {
          const encoded = Buffer.from(`${obj.username}:${obj.key}`, 'utf8').toString('base64');
          return { header: `Basic ${encoded}`, display: `${obj.username}:${obj.key}`, mode: 'basic' };
        }
      } catch {
        // fall through to bearer
      }
    }
    if (rawToken.includes(':') && !rawToken.startsWith('KGAT_')) {
      const encoded = Buffer.from(rawToken, 'utf8').toString('base64');
      return { header: `Basic ${encoded}`, display: rawToken, mode: 'basic' };
    }
    return { header: `Bearer ${rawToken}`, display: rawToken, mode: 'bearer' };
  }

  if (envUser && envKey) {
    const encoded = Buffer.from(`${envUser}:${envKey}`, 'utf8').toString('base64');
    return { header: `Basic ${encoded}`, display: `${envUser}:${envKey}`, mode: 'basic' };
  }

  const localCreds = readLocalKaggleJson();
  if (localCreds) {
    const encoded = Buffer.from(`${localCreds.username}:${localCreds.key}`, 'utf8').toString('base64');
    return { header: `Basic ${encoded}`, display: `${localCreds.username}:${localCreds.key}`, mode: 'basic' };
  }

  return null;
}

function getToken() {
  const auth = resolveKaggleAuth();
  return auth ? auth.display : '';
}

function getMaskedToken() {
  const token = getToken();
  if (!token) return '';
  if (token.length <= 10) return '***';
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

async function kaggleFetch(apiPath) {
  const auth = resolveKaggleAuth();
  if (!auth) {
    throw new Error('KAGGLE_API_TOKEN (or KAGGLE_USERNAME + KAGGLE_KEY) is not configured');
  }
  const res = await fetch(`${KAGGLE_API_BASE}${apiPath}`, {
    method: 'GET',
    headers: {
      Authorization: auth.header,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Kaggle auth failed (${res.status}). Use a KGAT_... token in KAGGLE_API_TOKEN, username:key, or KAGGLE_USERNAME + KAGGLE_KEY.`
      );
    }
    throw new Error(`Kaggle API error (${res.status}): ${errText || res.statusText}`);
  }
  return res.json();
}

async function checkKaggleConnection() {
  const auth = resolveKaggleAuth();
  if (!auth) {
    return {
      connected: false,
      configured: false,
      maskedToken: '',
      message: 'No KAGGLE_API_TOKEN or KAGGLE_USERNAME/KAGGLE_KEY found',
    };
  }
  try {
    const sample = await kaggleFetch('/datasets/list?search=healthcare&pageSize=1');
    return {
      connected: true,
      configured: true,
      authMode: auth.mode,
      maskedToken: getMaskedToken(),
      message: 'Connected to Kaggle API v1',
      sampleCount: Array.isArray(sample) ? sample.length : 0,
    };
  } catch (err) {
    return {
      connected: false,
      configured: true,
      authMode: auth.mode,
      maskedToken: getMaskedToken(),
      message: err.message,
    };
  }
}

async function searchMedicalDatasets(query = 'hospital healthcare') {
  const q = encodeURIComponent(query.trim() || 'healthcare');
  const items = await kaggleFetch(`/datasets/list?search=${q}&pageSize=8`);
  if (!Array.isArray(items)) return [];
  return items.map((d) => ({
    ref: d.ref || '',
    title: d.title || d.ref || 'Untitled Dataset',
    subtitle: d.subtitle || '',
    creatorName: d.creatorName || '',
    totalBytes: d.totalBytes || 0,
    downloadCount: d.downloadCount || 0,
    voteCount: d.voteCount || 0,
    lastUpdated: d.lastUpdated || '',
    url: d.url || (d.ref ? `https://www.kaggle.com/datasets/${d.ref}` : 'https://www.kaggle.com/datasets'),
  }));
}

module.exports = {
  getToken,
  getMaskedToken,
  checkKaggleConnection,
  searchMedicalDatasets,
};
