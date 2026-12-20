import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Convert an AIUX `server-script.js` (`export default function server(data, options, input) { ... }`)
 * into a Service Portal `sp_widget.script` IIFE.
 */
export function convertServerScriptToSp(rawSource) {
  const src = String(rawSource || '').trim();
  if (!src) return '';

  const namedMatch = src.match(/export\s+default\s+function\s+([A-Za-z0-9_$]+)\s*\(/);
  if (namedMatch) {
    const fnName = namedMatch[1];
    const body = src.replace(/export\s+default\s+/, '');
    return `(function() {\n${body}\n  ${fnName}(data, options, input);\n})();`;
  }

  const anon = src.replace(/export\s+default\s+function\s*\(/, 'function server(');
  return `(function() {\n${anon}\n  server(data, options, input);\n})();`;
}

const AIUX_SHIM_CORE = `
import { LitElement } from 'lit';
export class AIUXElement extends LitElement {
  static properties = { data: { type: Object }, loaderData: { type: Object } };
  createRenderRoot() { return this; }
}
export class AIUXWidgetElement extends AIUXElement {}
const noopDec = () => (target) => target;
export const decorators = {
  name: noopDec,
  description: noopDec,
  bestFor: noopDec,
  chatCompatible: noopDec,
  category: noopDec,
  server: noopDec,
  discoverable: noopDec,
  acl: noopDec,
  global: noopDec,
};
export const getSystemProperty = (_key, fallback = '') => fallback;
export const sp = {};
export const aiuxFetch = (...args) => fetch(...args);
`;

const AIUX_SHIM_SERVICES = `
import { LitElement, html } from 'lit';
export const i18n = { getMessage: (msg) => msg };
export const navLayoutContext = {
  _val: {},
  get() { return this._val; },
  set(v) { this._val = v; },
};
export const navigate = (path) => { window.location.href = path; };
export const getGlobalRouter = () => ({ navigate });

export class ListDataManager {
  static async fetch({ table = 'incident', query = '', limit = 20 } = {}) {
    const params = new URLSearchParams({
      sysparm_display_value: 'all',
      sysparm_limit: String(limit),
    });
    if (query) params.set('sysparm_query', query);
    const res = await fetch('/api/now/table/' + encodeURIComponent(table) + '?' + params.toString());
    if (!res.ok) return { records: [], total: 0 };
    const json = await res.json();
    const records = Array.isArray(json?.result) ? json.result : [];
    return { records, total: records.length };
  }
}

class AiuxListConnected extends LitElement {
  static properties = {
    table: { type: String },
    query: { type: String },
    data: { type: Object },
    listOptions: { type: Object },
    _records: { type: Array, state: true },
    _loading: { type: Boolean, state: true },
    _search: { type: String, state: true },
  };
  createRenderRoot() { return this; }
  constructor() {
    super();
    this.table = 'incident';
    this.query = 'active=true';
    this._records = [];
    this._loading = false;
    this._search = '';
  }
  async connectedCallback() {
    super.connectedCallback();
    if (this.data?.records?.length) {
      this._records = this.data.records;
    } else {
      await this._load();
    }
  }
  async _load() {
    this._loading = true;
    const res = await ListDataManager.fetch({ table: this.table, query: this.query }).catch(() => ({ records: [] }));
    this._records = res.records || [];
    this._loading = false;
  }
  _val(rec, field) {
    const f = rec?.[field];
    if (f && typeof f === 'object') return f.display_value ?? f.value ?? '';
    return f ?? '';
  }
  render() {
    const heading = this.listOptions?.heading || this.table;
    const q = this._search.toLowerCase();
    const rows = this._records.filter((r) => {
      if (!q) return true;
      return (this._val(r, 'number') + ' ' + this._val(r, 'short_description')).toLowerCase().includes(q);
    });
    return html\`
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <strong style="font-size:16px;">\${heading}</strong>
            <span style="font-size:12px;padding:2px 8px;border-radius:999px;background:#e5e7eb;color:#374151;">\${rows.length}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <input type="search" placeholder="Filter..." .value=\${this._search} @input=\${(e) => { this._search = e.target.value; }} style="padding:6px 10px;border:1px solid #d1d5db;border-radius:8px;font-size:13px;" />
            <button @click=\${() => this._load()} style="padding:6px 12px;border:1px solid #d1d5db;border-radius:8px;background:#fff;cursor:pointer;font-size:13px;">↻ Refresh</button>
          </div>
        </div>
        \${this._loading
          ? html\`<div style="padding:20px;color:#6b7280;font-size:14px;">Loading \${this.table} records...</div>\`
          : rows.length === 0
            ? html\`<div style="padding:20px;color:#6b7280;font-size:14px;">No records found.</div>\`
            : html\`
                <div style="overflow-x:auto;border:1px solid #e5e7eb;border-radius:10px;">
                  <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:left;">
                    <thead>
                      <tr style="background:#f9fafb;border-bottom:1px solid #e5e7eb;color:#4b5563;">
                        <th style="padding:10px 12px;">Number</th>
                        <th style="padding:10px 12px;">Short description</th>
                        <th style="padding:10px 12px;">State</th>
                        <th style="padding:10px 12px;">Priority</th>
                        <th style="padding:10px 12px;">Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      \${rows.map((r) => html\`
                        <tr style="border-bottom:1px solid #f3f4f6;">
                          <td style="padding:10px 12px;font-weight:600;white-space:nowrap;">\${this._val(r, 'number')}</td>
                          <td style="padding:10px 12px;">\${this._val(r, 'short_description')}</td>
                          <td style="padding:10px 12px;white-space:nowrap;">\${this._val(r, 'state')}</td>
                          <td style="padding:10px 12px;white-space:nowrap;">\${this._val(r, 'priority')}</td>
                          <td style="padding:10px 12px;white-space:nowrap;color:#6b7280;">\${this._val(r, 'sys_updated_on')}</td>
                        </tr>
                      \`)}
                    </tbody>
                  </table>
                </div>
              \`}
      </div>
    \`;
  }
}
if (!customElements.get('aiux-list-connected')) {
  customElements.define('aiux-list-connected', AiuxListConnected);
}
`;

async function bundleLuxEntry(entryFile, rootDir) {
  const hasLocalLit = fs.existsSync(path.join(rootDir, 'node_modules', 'lit'));

  const aiuxShimPlugin = {
    name: 'jsn-aiux-shim',
    setup(build) {
      build.onResolve({ filter: /^@servicenow\/aiux/ }, (args) => ({
        path: args.path,
        namespace: 'aiux-shim',
      }));
      build.onLoad({ filter: /.*/, namespace: 'aiux-shim' }, (args) => {
        if (args.path.includes('components-core')) {
          return { contents: AIUX_SHIM_CORE, loader: 'js', resolveDir: rootDir };
        }
        return { contents: AIUX_SHIM_SERVICES, loader: 'js', resolveDir: rootDir };
      });
      if (!hasLocalLit) {
        build.onResolve({ filter: /^lit(\/.*)?$/ }, (args) => ({
          path: args.path === 'lit' ? 'https://cdn.jsdelivr.net/npm/lit@3/+esm' : `https://cdn.jsdelivr.net/npm/lit@3/${args.path.slice(4)}/+esm`,
          external: true,
        }));
      }
    },
  };

  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    write: false,
    format: 'esm',
    target: ['es2022'],
    loader: { '.js': 'ts' },
    tsconfigRaw: JSON.stringify({
      compilerOptions: {
        experimentalDecorators: true,
        useDefineForClassFields: false,
      },
    }),
    plugins: [aiuxShimPlugin],
    absWorkingDir: rootDir,
  });

  return result.outputFiles[0].text;
}

/**
 * Discover a Lux Lab (`src/lux`) project and resolve a widget or page entry.
 */
export async function resolveLuxProject(dirPath, { widget, page } = {}) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const aiuxJson = readJsonIfExists(path.join(rootDir, 'aiux.json'));
  const nowConfig = readJsonIfExists(path.join(rootDir, 'now.config.json'));
  const srcDirRel = aiuxJson?.srcDir || 'src/lux';
  const srcDir = path.join(rootDir, srcDirRel);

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

  const landingPage = String(aiuxJson?.landing || '').replace(/^\/+/, '');
  let kind;
  let targetName;
  let entryFile;
  let serverScriptFile = null;

  if (widget) {
    const candidate = path.join(widgetsDir, widget, 'index.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux widget "${widget}" not found in ${widgetsDir}. Available: ${widgets.join(', ') || 'none'}`);
    }
    kind = 'widget';
    targetName = widget;
    entryFile = candidate;
    const srv = path.join(widgetsDir, widget, 'server-script.js');
    if (fs.existsSync(srv)) serverScriptFile = srv;
  } else if (page || (pages.length > 0 && (landingPage && pages.includes(landingPage) ? true : !widgets.length))) {
    const chosen = page || (pages.includes(landingPage) ? landingPage : pages[0]);
    const candidate = path.join(pagesDir, chosen, 'page.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux page "${chosen}" not found in ${pagesDir}. Available: ${pages.join(', ') || 'none'}`);
    }
    kind = 'page';
    targetName = chosen;
    entryFile = candidate;
  } else {
    const chosen = widgets[0];
    kind = 'widget';
    targetName = chosen;
    entryFile = path.join(widgetsDir, chosen, 'index.js');
    const srv = path.join(widgetsDir, chosen, 'server-script.js');
    if (fs.existsSync(srv)) serverScriptFile = srv;
  }

  const rawClient = fs.readFileSync(entryFile, 'utf-8');
  const rawServer = serverScriptFile ? fs.readFileSync(serverScriptFile, 'utf-8') : '';

  const tagMatch = rawClient.match(/@customElement\(\s*['"]([^'"]+)['"]\s*\)/);
  const tagName = tagMatch ? tagMatch[1] : `jsn-lux-${targetName.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`;

  const browserModule = await bundleLuxEntry(entryFile, rootDir);

  const bodyHtml = `<${tagName}></${tagName}>`;

  // Pick up compiled Horizon + Tailwind/DaisyUI CSS from dist/client/ when present
  const distClientDir = path.join(rootDir, 'dist', 'client');
  const compiledCssParts = [];
  if (fs.existsSync(distClientDir)) {
    const cssFiles = fs
      .readdirSync(distClientDir)
      .filter((f) => /^app-(head|tailwind)-.+\.css$/i.test(f))
      .sort();
    for (const file of cssFiles) {
      compiledCssParts.push(fs.readFileSync(path.join(distClientDir, file), 'utf-8'));
    }
  }

  const fallbackStyles = `:root { --surface: #ffffff; --text-primary: #111827; --text-tertiary: #6b7280; }
body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f8fafc; color: var(--text-primary); }`;

  const styles = compiledCssParts.length > 0 ? compiledCssParts.join('\n') : fallbackStyles;

  const html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || targetName}</title>\n<style>\n${styles}\n</style>\n</head>\n<body>\n${bodyHtml}\n<script type="module">\n${browserModule}\n</script>\n</body>\n</html>`;

  const htmlWithoutLocalScripts = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || targetName}</title>\n<style>\n/*<![CDATA[*/\n${styles}\n/*]]>*/\n</style>\n</head>\n<body>\n${bodyHtml}\n</body>\n</html>`;

  return {
    rootDir,
    entryPath: entryFile,
    isLuxProject: true,
    luxKind: kind,
    luxTarget: targetName,
    tagName,
    scope: nowConfig?.scope || null,
    html,
    htmlWithoutLocalScripts,
    bodyHtml,
    styles,
    clientScript: browserModule,
    serverScript: convertServerScriptToSp(rawServer),
    hasServerScript: Boolean(serverScriptFile),
    inlinedAssets: [path.relative(rootDir, entryFile), ...(serverScriptFile ? [path.relative(rootDir, serverScriptFile)] : [])],
    hasAiuxJson: Boolean(aiuxJson),
    defaultName: (aiuxJson?.basename || targetName).replace(/[^a-z0-9_]+/gi, '_').toLowerCase().slice(0, 40),
    description: aiuxJson?.name ? `${aiuxJson.name} (${targetName})` : targetName,
    bytes: Buffer.byteLength(html, 'utf-8'),
  };
}
