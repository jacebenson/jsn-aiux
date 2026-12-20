import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer as createViteServer } from 'vite';
import { sharedViteConfig, PACKAGE_DIR } from './build.js';
import { FALLBACK_STYLES, discoverLuxProject, selectLuxEntry } from './project.js';
import { convertServerScriptToSp } from './lux.js';
import { PREFERENCES_MODAL_HTML } from './preferences-modal.js';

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

function buildLuxShellHtml(rootDir, discovery, { kind, name }) {
  const entry = selectLuxEntry(discovery, kind === 'page' ? { page: name } : { widget: name });
  const styles = entry.compiledCss || FALLBACK_STYLES;
  const widgetDataMap = {};
  if (entry.rawServer) {
    widgetDataMap[entry.tagName] = evalServerDataViaJsn(convertServerScriptToSp(entry.rawServer));
  }
  if (kind === 'page' && discovery.widgets.length > 0) {
    for (const w of discovery.widgets) {
      try {
        const wEntry = selectLuxEntry(discovery, { widget: w });
        if (wEntry.rawServer && entry.rawClient.includes(wEntry.tagName)) {
          widgetDataMap[wEntry.tagName] = evalServerDataViaJsn(convertServerScriptToSp(wEntry.rawServer));
        }
      } catch {
        // Ignore widgets that cannot be resolved
      }
    }
  }
  const safeWidgetDataMap = JSON.stringify(widgetDataMap).replace(/<\/script>/gi, '<\\/script>');
  const parts = {
    appName: discovery.aiuxJson?.name || path.basename(rootDir),
    widgets: discovery.widgets,
    pages: discovery.pages,
  };
  const navItems = [
    ...parts.widgets.map((w) => ({ kind: 'widget', name: w, href: `/?widget=${encodeURIComponent(w)}` })),
    ...parts.pages.map((p) => ({ kind: 'page', name: p, href: `/?page=${encodeURIComponent(p)}` })),
  ];
  const entryUrl = '/' + path.relative(rootDir, entry.entryFile).split(path.sep).join('/');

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
    ${styles}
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
      ${entry.bodyHtml}
    </div>
  </main>
  <script type="module">
    import ${JSON.stringify(entryUrl)};
    const widgetDataMap = ${safeWidgetDataMap};
    const applyWidgetData = () => {
      for (const [tag, data] of Object.entries(widgetDataMap)) {
        document.querySelectorAll(tag).forEach((wEl) => { wEl.data = data; });
      }
    };
    applyWidgetData();
    setTimeout(applyWidgetData, 50);
    const el = document.querySelector('${entry.tagName}');
    if (el && typeof el.constructor?.loader === 'function') {
      const query = Object.fromEntries(new URLSearchParams(window.location.search).entries());
      el.constructor.loader({ query }).then((ld) => { el.loaderData = ld; setTimeout(applyWidgetData, 50); }).catch(() => {});
    }
  </script>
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

export async function startDevServer({ dir = '.', port = 3000 }) {
  const rootDir = path.resolve(String(dir || '.'));
  const luxDiscovery = discoverLuxProject(rootDir);
  const serveDir = luxDiscovery ? rootDir : resolveServeDir(rootDir);

  let vite;
  const httpServer = http.createServer(async (req, res, next) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const urlPath = parsedUrl.pathname;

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

    if (luxDiscovery && urlPath === '/') {
      try {
        const current = discoverLuxProject(rootDir) || luxDiscovery;
        const widgetParam = parsedUrl.searchParams.get('widget');
        const pageParam = parsedUrl.searchParams.get('page');
        const kind = widgetParam ? 'widget' : (pageParam || current.pages.length > 0 ? 'page' : 'widget');
        const name = widgetParam || pageParam || (kind === 'page' ? (current.pages.includes('home') ? 'home' : current.pages[0]) : current.widgets[0]);
        let html = buildLuxShellHtml(rootDir, current, { kind, name });
        html = await vite.transformIndexHtml(req.url || '/', html);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(typeof html === 'string' ? html : html.html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`jsn-aiux dev error:\n\n${err.message}`);
      }
      return;
    }

    if (!luxDiscovery && (urlPath === '/' || urlPath.endsWith('.html'))) {
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const filePath = path.resolve(serveDir, rel);
      if (filePath.startsWith(serveDir) && fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory()) {
        try {
          let html = fs.readFileSync(filePath, 'utf-8');
          html = await vite.transformIndexHtml(req.url || '/', html);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(typeof html === 'string' ? html : html.html);
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`jsn-aiux dev error:\n\n${err.message}`);
        }
        return;
      }
    }

    if (vite) {
      vite.middlewares(req, res, next);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });

  vite = await createViteServer({
    ...sharedViteConfig(serveDir),
    appType: 'custom',
    server: {
      middlewareMode: true,
      hmr: { server: httpServer },
      fs: { allow: [serveDir, PACKAGE_DIR] },
    },
  });

  // Vite middleware falls through without writing; finish with a clean 404.
  const handler = httpServer.listeners('request')[0];
  httpServer.removeAllListeners('request');
  httpServer.on('request', (req, res) => {
    handler(req, res, () => {
      if (!res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      }
    });
  });

  const realClose = httpServer.close.bind(httpServer);
  httpServer.close = (cb) => {
    Promise.resolve()
      .then(() => vite?.close())
      .catch(() => {})
      .finally(() => realClose(cb));
    return httpServer;
  };

  return new Promise((resolve, reject) => {
    httpServer.once('error', (err) => {
      Promise.resolve(vite?.close()).catch(() => {}).finally(() => reject(err));
    });
    httpServer.listen(port, '127.0.0.1', () => {
      const addr = httpServer.address();
      resolve({
        server: httpServer,
        vite,
        serveDir,
        port: addr.port,
        url: `http://localhost:${addr.port}`,
        isLux: Boolean(luxDiscovery),
      });
    });
  });
}
