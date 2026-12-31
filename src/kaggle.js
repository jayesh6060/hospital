const KAGGLE_API_BASE = 'https://www.kaggle.com/api/v1';

function getToken() {
  return (process.env.KAGGLE_API_TOKEN || '').trim();
}

function getMaskedToken() {
  const token = getToken();
  if (!token) return '';
  if (token.length <= 10) return '***';
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

async function kaggleFetch(path) {
  const token = getToken();
  if (!token) {
    throw new Error('KAGGLE_API_TOKEN is not configured in environment');
  }
  const res = await fetch(`${KAGGLE_API_BASE}${path}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Kaggle API error (${res.status}): ${errText || res.statusText}`);
  }
  return res.json();
}

async function checkKaggleConnection() {
  const token = getToken();
  if (!token) {
    return { connected: false, configured: false, maskedToken: '', message: 'No KAGGLE_API_TOKEN found' };
  }
  try {
    const sample = await kaggleFetch('/datasets/list?search=healthcare&pageSize=1');
    return {
      connected: true,
      configured: true,
      maskedToken: getMaskedToken(),
      message: 'Connected to Kaggle API v1',
      sampleCount: Array.isArray(sample) ? sample.length : 0,
    };
  } catch (err) {
    return {
      connected: false,
      configured: true,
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

