import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadRawRecords,
  cleanRecords,
  filterRecords,
  computeSummary,
  computeServiceStats,
  computeDailySeries,
} from './data.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStaticFile(res, reqPath) {
  const safePath = path.normalize(reqPath === '/' ? '/index.html' : reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500);
      res.end(err.code === 'ENOENT' ? 'Not found' : 'Internal server error');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

export function createAppServer({ dataPath } = {}) {
  const raw = loadRawRecords(dataPath);
  const { records: cleanedRecords, quality } = cleanRecords(raw);

  const allServices = Array.from(new Set(cleanedRecords.map((r) => r.service))).sort();
  const dates = cleanedRecords.map((r) => r.date);
  const dateBounds = {
    min: dates[0] ?? '',
    max: dates[dates.length - 1] ?? '',
  };

  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, records: cleanedRecords.length });
    }

    if (req.method === 'GET' && url.pathname === '/api/usage') {
      const service = url.searchParams.get('service') || 'all';
      const from = url.searchParams.get('from') || '';
      const to = url.searchParams.get('to') || '';
      const q = url.searchParams.get('q') || '';

      const filtered = filterRecords(cleanedRecords, { service, from, to, q });
      const summary = computeSummary(filtered);
      const services = computeServiceStats(filtered);
      const daily = computeDailySeries(filtered);

      return sendJson(res, 200, {
        summary,
        services,
        daily,
        records: filtered,
        allServices,
        dateBounds,
        quality,
      });
    }

    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      return serveStaticFile(res, url.pathname);
    }

    res.writeHead(405);
    res.end('Method not allowed');
  });
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`Operations Dashboard running at http://localhost:${port}`);
  });
}
