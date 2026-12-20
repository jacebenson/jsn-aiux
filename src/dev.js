import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const LIVE_RELOAD_SNIPPET = `
<script>
  new EventSource('/__jsn_aiux_reload').onmessage = () => location.reload();
</script>
`;

export function resolveServeDir(dirPath) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const candidates = [
    path.join(rootDir, 'dist', 'index.html'),
    path.join(rootDir, 'index.html'),
    path.join(rootDir, 'src', 'client', 'index.html'),
  ];
  const entry = candidates.find((p) => fs.existsSync(p));
  if (!entry) {
    throw new Error(`No index.html found in ${rootDir}.`);
  }
  return path.dirname(entry);
}

export function startDevServer({ dir = '.', port = 3000 }) {
  const serveDir = resolveServeDir(dir);
  const clients = new Set();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/__jsn_aiux_reload') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(':\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const filePath = path.resolve(serveDir, rel);
    if (!filePath.startsWith(serveDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });

    if (ext === '.html') {
      const html = fs.readFileSync(filePath, 'utf-8');
      const injected = html.includes('</body>')
        ? html.replace('</body>', `${LIVE_RELOAD_SNIPPET}</body>`)
        : `${html}${LIVE_RELOAD_SNIPPET}`;
      res.end(injected);
    } else {
      fs.createReadStream(filePath).pipe(res);
    }
  });

  const watcher = fs.watch(serveDir, { recursive: true }, () => {
    for (const client of clients) {
      client.write('data: reload\n\n');
    }
  });

  server.on('close', () => watcher.close());

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, serveDir, port: addr.port, url: `http://localhost:${addr.port}` });
    });
  });
}
