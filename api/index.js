const { URL } = require('node:url');
const { initDb } = require('../src/db');
const { ingestKaggleDatasets } = require('../src/kaggle_ingest');
const { handleApiRequest } = require('../src/routes');

let readyPromise = null;

function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      await initDb();
      await ingestKaggleDatasets();
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

module.exports = async (req, res) => {
  try {
    await ensureReady();
    const proto = req.headers['x-forwarded-proto'] || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
    const urlObj = new URL(req.url, `${proto}://${host}`);
    const rewrittenPath = urlObj.searchParams.get('__vercel_path');
    if (rewrittenPath !== null) {
      urlObj.searchParams.delete('__vercel_path');
      const cleaned = rewrittenPath.replace(/^\/+/, '');
      urlObj.pathname = cleaned ? `/api/${cleaned}` : '/api';
    }
    await handleApiRequest(req, res, urlObj);
  } catch (err) {
    console.error('API request failed:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
  }
};
