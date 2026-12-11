import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const ROOT_PREFIX = ROOT_DIR.endsWith(path.sep) ? ROOT_DIR : ROOT_DIR + path.sep;

function parseArgs() {
  let port = Number(process.env.PORT || 4173);
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      port = Number(args[i + 1]);
      i += 1;
    }
  }
  return { port };
}

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.csv': 'text/csv; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const COMPRESSIBLE = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.csv', '.txt']);

async function resolveTarget(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const cleanRel = decoded === '/' ? 'FinancialDashboard.htm' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(ROOT_DIR, cleanRel);
  if (resolved !== ROOT_DIR && !resolved.startsWith(ROOT_PREFIX)) {
    return 'FORBIDDEN';
  }
  try {
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) {
      for (const idx of ['index.html', 'index.htm']) {
        const idxPath = path.join(resolved, idx);
        try {
          const idxStat = await fs.stat(idxPath);
          if (idxStat.isFile()) return idxPath;
        } catch {
          // continue
        }
      }
      return null;
    }
    return stat.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function getCacheControl(relPath, ext) {
  if (ext === '.htm' || ext === '.html') return 'no-cache';
  if (relPath.startsWith('site_libs/') || relPath.startsWith('fonts/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=300';
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const target = await resolveTarget(reqUrl.pathname);

    if (target === 'FORBIDDEN') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (!target) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const mime = MIME_MAP[ext] || 'application/octet-stream';
    const relPath = path.relative(ROOT_DIR, target).replace(/\\/g, '/');
    const acceptEnc = String(req.headers['accept-encoding'] || '');

    try {
      const raw = await fs.readFile(target);
      const useGzip = acceptEnc.includes('gzip') && COMPRESSIBLE.has(ext) && raw.length >= 1024;
      const body = useGzip ? zlib.gzipSync(raw) : raw;
      const headers = {
        'Content-Type': mime,
        'Cache-Control': getCacheControl(relPath, ext),
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(body.length)
      };
      if (useGzip) headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { port } = parseArgs();
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Nexus static server listening on http://127.0.0.1:${port} (root: ${ROOT_DIR})`);
  });
}
