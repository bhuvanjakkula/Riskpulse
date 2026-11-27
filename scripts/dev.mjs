import http from 'node:http';
import fs from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const isCloud = Boolean(process.env.RENDER || process.env.PORT || process.env.HOST === '0.0.0.0');

if (isCloud) {
  const distDir = resolve(rootDir, 'dist');
  const { default: apiHandler } = await import('../api/index.js');

  const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8'
  };

  const CLEAN_ROUTES = {
    '/': 'index.html',
    '/plans': 'plans.html',
    '/app': 'app.html',
    '/dashboard': 'dashboard.html'
  };

  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 10000);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      if (pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await apiHandler(req, res);
        return;
      }

      if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }

      const mapped = CLEAN_ROUTES[pathname] || pathname.replace(/^\/+/, '');
      const candidate = resolve(distDir, mapped);
      if (!candidate.startsWith(distDir) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const ext = extname(candidate).toLowerCase();
      const body = fs.readFileSync(candidate);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err?.message || 'Internal server error' }));
    }
  });

  server.listen(port, host, () => {
    console.log(`RiskPulse server listening on http://${host}:${port}`);
  });

  const stop = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  process.chdir(resolve(rootDir, 'riskpulse'));
  await import('../riskpulse/scripts/build.mjs');
  await import('../riskpulse/scripts/desktop.mjs');
}
