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
  static async fetch({ table = 'incident', query = '', limit = 20, offset = 0, orderBy = 'number', orderDir = 'DESC' } = {}) {
    const orderToken = (orderDir === 'ASC' ? 'ORDERBY' : 'ORDERBYDESC') + orderBy;
    const fullQuery = query ? query + '^' + orderToken : orderToken;
    const params = new URLSearchParams({
      sysparm_display_value: 'all',
      sysparm_limit: String(limit),
      sysparm_offset: String(offset),
      sysparm_query: fullQuery,
    });
    const statsParams = new URLSearchParams({ sysparm_count: 'true' });
    if (query) statsParams.set('sysparm_query', query);

    const [tableRes, statsRes] = await Promise.all([
      fetch('/api/now/table/' + encodeURIComponent(table) + '?' + params.toString()),
      fetch('/api/now/stats/' + encodeURIComponent(table) + '?' + statsParams.toString()).catch(() => null),
    ]);
    if (!tableRes.ok) return { records: [], total: 0 };
    const json = await tableRes.json();
    const records = Array.isArray(json?.result) ? json.result : [];
    let total = records.length;
    if (statsRes && statsRes.ok) {
      const statsJson = await statsRes.json().catch(() => null);
      const count = Number(statsJson?.result?.stats?.count);
      if (Number.isFinite(count)) total = count;
    }
    return { records, total };
  }
}

const ALL_COLUMNS = [
  { key: 'number', label: 'Number' },
  { key: 'opened_at', label: 'Opened' },
  { key: 'short_description', label: 'Short description' },
  { key: 'state', label: 'State' },
  { key: 'priority', label: 'Priority' },
  { key: 'assigned_to', label: 'Assigned to' },
  { key: 'sys_updated_on', label: 'Updated' },
];

class AiuxListConnected extends LitElement {
  static properties = {
    table: { type: String },
    query: { type: String },
    data: { type: Object },
    listOptions: { type: Object },
    _records: { type: Array, state: true },
    _total: { type: Number, state: true },
    _offset: { type: Number, state: true },
    _limit: { type: Number, state: true },
    _orderBy: { type: String, state: true },
    _orderDir: { type: String, state: true },
    _columns: { type: Array, state: true },
    _showColPicker: { type: Boolean, state: true },
    _showFilter: { type: Boolean, state: true },
    _condField: { type: String, state: true },
    _condOp: { type: String, state: true },
    _condVal: { type: String, state: true },
    _loading: { type: Boolean, state: true },
    _search: { type: String, state: true },
  };
  createRenderRoot() { return this; }
  constructor() {
    super();
    this.table = 'incident';
    this.query = 'active=true';
    this._records = [];
    this._total = 0;
    this._offset = 0;
    this._limit = 20;
    this._orderBy = 'number';
    this._orderDir = 'DESC';
    this._columns = ['number', 'opened_at', 'short_description', 'state', 'priority'];
    this._showColPicker = false;
    this._showFilter = false;
    this._condField = 'priority';
    this._condOp = '=';
    this._condVal = '1';
    this._loading = false;
    this._search = '';
  }
  async connectedCallback() {
    super.connectedCallback();
    if (this.data?.records?.length) {
      this._records = this.data.records;
      this._total = this.data.total ?? this.data.records.length;
    } else {
      await this._load();
    }
  }
  async _load() {
    this._loading = true;
    const res = await ListDataManager.fetch({
      table: this.table,
      query: this.query,
      limit: this._limit,
      offset: this._offset,
      orderBy: this._orderBy,
      orderDir: this._orderDir,
    }).catch(() => ({ records: [], total: 0 }));
    this._records = res.records || [];
    this._total = res.total ?? this._records.length;
    this._loading = false;
  }
  _toggleSort(col) {
    if (this._orderBy === col) {
      this._orderDir = this._orderDir === 'DESC' ? 'ASC' : 'DESC';
    } else {
      this._orderBy = col;
      this._orderDir = 'ASC';
    }
    this._offset = 0;
    this._load();
  }
  _removeQueryTerm(idx) {
    const terms = String(this.query || '').split('^').filter(Boolean);
    terms.splice(idx, 1);
    this.query = terms.join('^');
    this._offset = 0;
    this.dispatchEvent(new CustomEvent('aiux-list-connected:query-updated', { detail: { query: this.query }, bubbles: true, composed: true }));
    this._load();
  }
  _addCondition() {
    if (!this._condField || this._condVal === '') return;
    const expr = this._condField + this._condOp + this._condVal;
    const terms = String(this.query || '').split('^').filter(Boolean);
    terms.push(expr);
    this.query = terms.join('^');
    this._offset = 0;
    this.dispatchEvent(new CustomEvent('aiux-list-connected:query-updated', { detail: { query: this.query }, bubbles: true, composed: true }));
    this._load();
  }
  _clearConditions() {
    this.query = '';
    this._offset = 0;
    this.dispatchEvent(new CustomEvent('aiux-list-connected:query-updated', { detail: { query: '' }, bubbles: true, composed: true }));
    this._load();
  }
  _toggleCol(key) {
    this._columns = this._columns.includes(key)
      ? this._columns.filter((c) => c !== key)
      : [...this._columns, key];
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
      return this._columns.some((c) => String(this._val(r, c)).toLowerCase().includes(q));
    });
    const terms = String(this.query || '').split('^').filter((t) => t && !/^ORDERBY/i.test(t));
    const activeCols = ALL_COLUMNS.filter((c) => this._columns.includes(c.key));
    const startIdx = this._total === 0 ? 0 : this._offset + 1;
    const endIdx = Math.min(this._offset + this._records.length, this._total);

    return html\`
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <strong style="font-size:17px;">\${heading}</strong>
            <span style="font-size:12px;padding:2px 8px;border-radius:999px;background:rgba(148,163,184,.2);">\${this._total}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;position:relative;">
            <input type="search" placeholder="Search..." .value=\${this._search} @input=\${(e) => { this._search = e.target.value; }} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:8px;background:transparent;color:inherit;font-size:13px;" />
            <button @click=\${() => { this._showFilter = !this._showFilter; }} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:8px;background:\${this._showFilter ? 'rgba(56,189,248,.2)' : 'transparent'};color:inherit;cursor:pointer;font-size:13px;">▽ Filter</button>
            <button @click=\${() => { this._showColPicker = !this._showColPicker; }} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:8px;background:transparent;color:inherit;cursor:pointer;font-size:13px;">⚙ Columns</button>
            <button @click=\${() => this._load()} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:8px;background:transparent;color:inherit;cursor:pointer;font-size:13px;">↻ Refresh</button>
            \${this._showColPicker ? html\`
              <div style="position:absolute;right:0;top:38px;z-index:20;background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:10px;padding:10px;min-width:180px;display:flex;flex-direction:column;gap:6px;box-shadow:0 10px 25px rgba(0,0,0,.35);">
                \${ALL_COLUMNS.map((c) => html\`
                  <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
                    <input type="checkbox" .checked=\${this._columns.includes(c.key)} @change=\${() => this._toggleCol(c.key)} />
                    <span>\${c.label}</span>
                  </label>
                \`)}
              </div>
            \` : ''}
          </div>
        </div>

        \${this._showFilter ? html\`
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px;border:1px solid rgba(148,163,184,.25);border-radius:10px;background:rgba(15,23,42,.35);">
            <select .value=\${this._condField} @change=\${(e) => { this._condField = e.target.value; }} style="padding:6px 8px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:#1e293b;color:#f8fafc;font-size:13px;">
              <option value="active">Active</option>
              <option value="priority">Priority</option>
              <option value="state">State</option>
              <option value="number">Number</option>
              <option value="short_description">Short description</option>
            </select>
            <select .value=\${this._condOp} @change=\${(e) => { this._condOp = e.target.value; }} style="padding:6px 8px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:#1e293b;color:#f8fafc;font-size:13px;">
              <option value="=">is</option>
              <option value="!=">is not</option>
              <option value="LIKE">contains</option>
              <option value="STARTSWITH">starts with</option>
            </select>
            <input type="text" placeholder="Value" .value=\${this._condVal} @input=\${(e) => { this._condVal = e.target.value; }} @keydown=\${(e) => { if (e.key === 'Enter') this._addCondition(); }} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:transparent;color:inherit;font-size:13px;min-width:140px;" />
            <button @click=\${() => this._addCondition()} style="padding:6px 12px;border:0;border-radius:6px;background:#38bdf8;color:#0f172a;font-weight:600;cursor:pointer;font-size:13px;">Run</button>
            <button @click=\${() => this._clearConditions()} style="padding:6px 10px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:transparent;color:inherit;cursor:pointer;font-size:13px;">Clear All</button>
          </div>
        \` : ''}

        \${terms.length > 0 ? html\`
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            \${terms.map((term, i) => html\`
              <span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:3px 10px;border-radius:999px;background:rgba(148,163,184,.18);border:1px solid rgba(148,163,184,.3);">
                <span>\${term.replace(/=/g, ' is ')}</span>
                <button @click=\${() => this._removeQueryTerm(i)} style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0;font-size:12px;">✕</button>
              </span>
            \`)}
          </div>
        \` : ''}

        \${this._loading
          ? html\`<div style="padding:20px;opacity:.7;font-size:14px;">Loading \${this.table} records...</div>\`
          : rows.length === 0
            ? html\`<div style="padding:20px;opacity:.7;font-size:14px;">No records found.</div>\`
            : html\`
                <div style="overflow-x:auto;border:1px solid rgba(148,163,184,.25);border-radius:10px;">
                  <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:left;">
                    <thead>
                      <tr style="border-bottom:1px solid rgba(148,163,184,.25);opacity:.85;">
                        \${activeCols.map((c) => html\`
                          <th @click=\${() => this._toggleSort(c.key)} style="padding:10px 12px;cursor:pointer;user-select:none;white-space:nowrap;">
                            \${c.label} \${this._orderBy === c.key ? (this._orderDir === 'ASC' ? '↑' : '↓') : '↕'}
                          </th>
                        \`)}
                      </tr>
                    </thead>
                    <tbody>
                      \${rows.map((r) => html\`
                        <tr style="border-bottom:1px solid rgba(148,163,184,.12);">
                          \${activeCols.map((c) => c.key === 'number'
                            ? html\`<td style="padding:10px 12px;font-weight:600;white-space:nowrap;"><a href="#\${this._val(r, 'sys_id')}" style="color:#38bdf8;text-decoration:none;">\${this._val(r, c.key)}</a></td>\`
                            : html\`<td style="padding:10px 12px;">\${this._val(r, c.key)}</td>\`
                          )}
                        </tr>
                      \`)}
                    </tbody>
                  </table>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;opacity:.8;padding-top:4px;">
                  <span>Showing \${startIdx}–\${endIdx} of \${this._total}</span>
                  <div style="display:flex;gap:6px;">
                    <button ?disabled=\${this._offset === 0} @click=\${() => { this._offset = Math.max(0, this._offset - this._limit); this._load(); }} style="padding:4px 10px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:transparent;color:inherit;cursor:pointer;">← Prev</button>
                    <button ?disabled=\${this._offset + this._limit >= this._total} @click=\${() => { this._offset += this._limit; this._load(); }} style="padding:4px 10px;border:1px solid rgba(148,163,184,.35);border-radius:6px;background:transparent;color:inherit;cursor:pointer;">Next →</button>
                  </div>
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
