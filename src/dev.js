import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveLuxProject } from './lux.js';
import { PREFERENCES_MODAL_HTML } from './preferences-modal.js';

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

function discoverLuxParts(rootDir) {
  const aiuxPath = path.join(rootDir, 'aiux.json');
  const aiuxJson = fs.existsSync(aiuxPath) ? JSON.parse(fs.readFileSync(aiuxPath, 'utf-8')) : null;
  const srcDir = path.join(rootDir, aiuxJson?.srcDir || 'src/lux');
  if (!fs.existsSync(srcDir)) return null;

  const widgetsDir = path.join(srcDir, 'widgets');
  const pagesDir = path.join(srcDir, 'pages');
  const widgets = fs.existsSync(widgetsDir)
    ? fs.readdirSync(widgetsDir).filter((d) => !d.startsWith('.') && fs.existsSync(path.join(widgetsDir, d, 'index.js')))
    : [];
  const pages = fs.existsSync(pagesDir)
    ? fs.readdirSync(pagesDir).filter((d) => !d.startsWith('.') && fs.existsSync(path.join(pagesDir, d, 'page.js')))
    : [];

  if (!widgets.length && !pages.length) return null;
  return { appName: aiuxJson?.name || path.basename(rootDir), srcDir, widgets, pages };
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function proxyApiViaJsn(method, fullPath, body) {
  const args = ['rest', fullPath, '--method', method, '--json'];
  if (body && method !== 'GET' && method !== 'HEAD') {
    args.push('--data', body);
  }
  const out = execFileSync('jsn', args, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
    timeout: 30000,
  });
  const parsed = JSON.parse(out);
  return parsed?.data !== undefined ? parsed.data : parsed;
}

function evalServerDataViaJsn(spServerScript) {
  if (!spServerScript) return {};
  const marker = '__JSN_AIUX_DATA__';
  const script = `var data = {}; var options = {}; var input = {};\n${spServerScript}\ngs.print('${marker}' + JSON.stringify(data));`;
  try {
    const out = execFileSync('jsn', ['eval', script, '--json'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    const parsed = JSON.parse(out);
    const text = String(parsed?.data?.output || parsed?.output || out);
    const idx = text.indexOf(marker);
    if (idx === -1) return {};
    const line = text.slice(idx + marker.length).split('\n')[0].trim();
    return JSON.parse(line);
  } catch {
    return {};
  }
}

async function renderLuxShellHtml(rootDir, parts, { kind, name }) {
  const resolved = await resolveLuxProject(rootDir, kind === 'page' ? { page: name } : { widget: name });
  const widgetDataMap = {};
  if (resolved.hasServerScript) {
    widgetDataMap[resolved.tagName] = evalServerDataViaJsn(resolved.serverScript);
  }
  // Also hydrate any embedded Lux widgets when rendering a page
  if (kind === 'page' && parts.widgets.length > 0) {
    for (const w of parts.widgets) {
      const wRes = await resolveLuxProject(rootDir, { widget: w }).catch(() => null);
      if (wRes?.hasServerScript && resolved.clientScript.includes(wRes.tagName)) {
        widgetDataMap[wRes.tagName] = evalServerDataViaJsn(wRes.serverScript);
      }
    }
  }
  const safeWidgetDataMap = JSON.stringify(widgetDataMap).replace(/<\/script>/gi, '<\\/script>');
  const navItems = [
    ...parts.widgets.map((w) => ({ kind: 'widget', name: w, href: `/?widget=${encodeURIComponent(w)}` })),
    ...parts.pages.map((p) => ({ kind: 'page', name: p, href: `/?page=${encodeURIComponent(p)}` })),
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${parts.appName} — ${name}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #151515; color: #f3f4f6; display: flex; min-height: 100vh; }
    aside { width: 240px; background: #1a1a1a; border-right: 1px solid #2a2a2a; padding: 20px 14px; display: flex; flex-direction: column; gap: 6px; }
    aside h2 { margin: 0 0 12px; font-size: 16px; padding: 0 10px; color: #ffffff; }
    aside a { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border-radius: 8px; text-decoration: none; color: #d1d5db; font-size: 14px; }
    aside a.active { background: #2a2a2a; font-weight: 600; color: #ffffff; }
    aside .badge { font-size: 11px; color: #9ca3af; background: #262626; padding: 2px 6px; border-radius: 999px; }
    main { flex: 1; padding: 20px 28px; overflow: auto; background: #151515; }
    .card { background: #1c1c1c; border: 1px solid #2a2a2a; border-radius: 12px; padding: 20px; max-width: 1400px; margin: 0 auto; }
    ${resolved.styles}
  </style>
</head>
<body>
  <aside>
    <h2>${parts.appName}</h2>
    ${navItems
      .map((item) => {
        const active = item.kind === kind && item.name === name ? 'active' : '';
        return `<a class="${active}" href="${item.href}"><span>${item.name}</span><span class="badge">${item.kind}</span></a>`;
      })
      .join('')}
    ${PREFERENCES_MODAL_HTML}
  </aside>
  <main>
    <div class="card">
      ${resolved.bodyHtml}
    </div>
  </main>
  <script type="module">
${resolved.clientScript}
    const widgetDataMap = ${safeWidgetDataMap};
    const applyWidgetData = () => {
      for (const [tag, data] of Object.entries(widgetDataMap)) {
        document.querySelectorAll(tag).forEach((wEl) => { wEl.data = data; });
      }
    };
    applyWidgetData();
    setTimeout(applyWidgetData, 50);
    const el = document.querySelector('${resolved.tagName}');
    if (el && typeof el.constructor?.loader === 'function') {
      const query = Object.fromEntries(new URLSearchParams(window.location.search).entries());
      el.constructor.loader({ query }).then((ld) => { el.loaderData = ld; setTimeout(applyWidgetData, 50); }).catch(() => {});
    }
  </script>
  ${LIVE_RELOAD_SNIPPET}
</body>
</html>`;
}

export function resolveServeDir(dirPath) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const candidates = [
    path.join(rootDir, 'dist', 'index.html'),
    path.join(rootDir, 'index.html'),
    path.join(rootDir, 'src', 'client', 'index.html'),
  ];
  const entry = candidates.find((p) => fs.existsSync(p));
  if (!entry) {
    throw new Error(`No index.html or src/lux project found in ${rootDir}.`);
  }
  return path.dirname(entry);
}

export function startDevServer({ dir = '.', port = 3000 }) {
  const rootDir = path.resolve(String(dir || '.'));
  const luxParts = discoverLuxParts(rootDir);
  const serveDir = luxParts ? luxParts.srcDir : resolveServeDir(rootDir);
  const clients = new Set();

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const urlPath = parsedUrl.pathname;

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

    if (urlPath.startsWith('/api/')) {
      try {
        const body = await readRequestBody(req);
        const fullPath = `${urlPath}${parsedUrl.search || ''}`;
        const data = proxyApiViaJsn(req.method || 'GET', fullPath, body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      } catch (err) {
        const raw = (err.stdout || err.stderr || err.message || '').toString().trim();
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: raw }));
      }
      return;
    }

    if (luxParts && urlPath === '/') {
      try {
        const currentParts = discoverLuxParts(rootDir) || luxParts;
        const widgetParam = parsedUrl.searchParams.get('widget');
        const pageParam = parsedUrl.searchParams.get('page');
        const kind = widgetParam ? 'widget' : (pageParam || currentParts.pages.length > 0 ? 'page' : 'widget');
        const name = widgetParam || pageParam || (kind === 'page' ? (currentParts.pages.includes('home') ? 'home' : currentParts.pages[0]) : currentParts.widgets[0]);
        const html = await renderLuxShellHtml(rootDir, currentParts, { kind, name });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`jsn-aiux dev build error:\n\n${err.message}`);
      }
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

  const watchers = [];
  let reloadTimer = null;
  const triggerReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      for (const client of clients) {
        client.write('data: reload\n\n');
      }
    }, 150);
  };

  function watchTree(dirToWatch) {
    try {
      watchers.push(fs.watch(dirToWatch, triggerReload));
      for (const entry of fs.readdirSync(dirToWatch, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
          watchTree(path.join(dirToWatch, entry.name));
        }
      }
    } catch {
      // Ignore unreadable directories
    }
  }
  watchTree(serveDir);

  server.on('close', () => {
    clearTimeout(reloadTimer);
    for (const w of watchers) w.close();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, serveDir, port: addr.port, url: `http://localhost:${addr.port}`, isLux: Boolean(luxParts) });
    });
  });
}
