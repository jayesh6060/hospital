const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

// Load .env file if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

const { initDb, isPostgres } = require('./src/db');
const { ingestKaggleDatasets } = require('./src/kaggle_ingest');
const { handleApiRequest } = require('./src/routes');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function serveStaticFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (pathname.startsWith('/api/')) {
    await handleApiRequest(req, res, urlObj);
    return;
  }

  // Static routing
  let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let targetFile = path.join(PUBLIC_DIR, safePath);

  if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
    // Support clean URLs like /admin -> /admin.html
    if (fs.existsSync(targetFile + '.html')) {
      targetFile = targetFile + '.html';
    } else {
      targetFile = path.join(PUBLIC_DIR, 'index.html');
    }
  }

  serveStaticFile(res, targetFile);
});

async function startServer() {
  await initDb();
  await ingestKaggleDatasets();
  server.listen(PORT, () => {
    console.log(`MedTrack Clinical Suite running at http://localhost:${PORT} (${isPostgres ? 'Supabase Postgres' : 'Local SQLite'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MedTrack server:', err);
  process.exit(1);
});

