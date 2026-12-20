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
  { key: 'caller_id', label: 'Caller' },
  { key: 'priority', label: 'Priority' },
  { key: 'state', label: 'State' },
  { key: 'category', label: 'Category' },
  { key: 'assignment_group', label: 'Assignment group' },
  { key: 'assigned_to', label: 'Assigned to' },
  { key: 'sys_updated_on', label: 'Updated' },
  { key: 'sys_updated_by', label: 'Updated by' },
];

function priorityBadgeStyle(text) {
  const s = String(text || '').toLowerCase();
  if (s.includes('1') || s.includes('critical')) return 'background:rgba(239,68,68,.18);color:#fca5a5;border:1px solid rgba(239,68,68,.35);';
  if (s.includes('2') || s.includes('high')) return 'background:rgba(245,158,11,.18);color:#fcd34d;border:1px solid rgba(245,158,11,.35);';
  if (s.includes('3') || s.includes('moderate')) return 'background:rgba(168,85,247,.18);color:#d8b4fe;border:1px solid rgba(168,85,247,.35);';
  if (s.includes('5') || s.includes('planning')) return 'background:rgba(34,197,94,.18);color:#86efac;border:1px solid rgba(34,197,94,.35);';
  return 'background:rgba(156,163,175,.16);color:#d1d5db;border:1px solid rgba(156,163,175,.3);';
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0][0] || '') + (parts[1]?.[0] || parts[0][1] || '')).toUpperCase();
}

function titleCaseTerm(term) {
  const clean = term.replace(/=/g, ' is ').replace(/!=/g, ' is not ').replace(/LIKE/g, ' contains ');
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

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
    _showColSearch: { type: Boolean, state: true },
    _colFilters: { type: Object, state: true },
    _showFilter: { type: Boolean, state: true },
    _condField: { type: String, state: true },
    _condOp: { type: String, state: true },
    _condVal: { type: String, state: true },
    _editRec: { type: Object, state: true },
    _editDraft: { type: Object, state: true },
    _savingEdit: { type: Boolean, state: true },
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
    this._columns = ALL_COLUMNS.map((c) => c.key);
    this._showColPicker = false;
    this._showColSearch = false;
    this._colFilters = {};
    this._showFilter = false;
    this._condField = 'priority';
    this._condOp = '=';
    this._condVal = '1';
    this._editRec = null;
    this._editDraft = {};
    this._savingEdit = false;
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
  _openEdit(rec) {
    this._editRec = rec;
    this._editDraft = {
      short_description: this._rawVal(rec, 'short_description'),
      state: this._rawVal(rec, 'state'),
      priority: this._rawVal(rec, 'priority'),
    };
  }
  async _saveEdit() {
    if (!this._editRec) return;
    const sysId = this._rawVal(this._editRec, 'sys_id');
    this._savingEdit = true;
    try {
      await fetch('/api/now/table/' + encodeURIComponent(this.table) + '/' + encodeURIComponent(sysId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this._editDraft),
      });
      this._editRec = null;
      await this._load();
    } finally {
      this._savingEdit = false;
    }
  }
  _val(rec, field) {
    const f = rec?.[field];
    if (f && typeof f === 'object') return f.display_value ?? f.value ?? '';
    return f ?? '';
  }
  _rawVal(rec, field) {
    const f = rec?.[field];
    if (f && typeof f === 'object') return f.value ?? f.display_value ?? '';
    return f ?? '';
  }
  render() {
    const heading = this.listOptions?.heading || this.table;
    const q = this._search.toLowerCase();
    const rows = this._records.filter((r) => {
      if (q && !this._columns.some((c) => String(this._val(r, c)).toLowerCase().includes(q))) return false;
      for (const [k, v] of Object.entries(this._colFilters)) {
        if (v && !String(this._val(r, k)).toLowerCase().includes(v.toLowerCase())) return false;
      }
      return true;
    });
    const terms = String(this.query || '').split('^').filter((t) => t && !/^ORDERBY/i.test(t));
    const activeCols = ALL_COLUMNS.filter((c) => this._columns.includes(c.key));
    const startIdx = this._total === 0 ? 0 : this._offset + 1;
    const endIdx = Math.min(this._offset + this._records.length, this._total);
    const totalPages = Math.max(1, Math.ceil(this._total / this._limit));
    const currentPage = Math.floor(this._offset / this._limit) + 1;

    return html\`
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <strong style="font-size:17px;color:#fff;">\${heading}</strong>
            <span style="font-size:12px;padding:2px 8px;border-radius:999px;background:#2a2a2a;color:#d1d5db;">\${this._total}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;position:relative;">
            <input type="search" placeholder="Search by keyword..." .value=\${this._search} @input=\${(e) => { this._search = e.target.value; }} style="padding:6px 10px;border:1px solid #333;border-radius:8px;background:#151515;color:#f3f4f6;font-size:13px;" />
            <button @click=\${() => { this._showFilter = !this._showFilter; }} style="padding:6px 10px;border:1px solid #333;border-radius:8px;background:\${this._showFilter ? '#2a2a2a' : 'transparent'};color:#f3f4f6;cursor:pointer;font-size:13px;">▽ Filter</button>
            <button @click=\${() => { this._showColPicker = !this._showColPicker; }} style="padding:6px 10px;border:1px solid #333;border-radius:8px;background:transparent;color:#f3f4f6;cursor:pointer;font-size:13px;">⚙ Columns</button>
            <button @click=\${() => this._load()} style="padding:6px 10px;border:1px solid #333;border-radius:8px;background:transparent;color:#f3f4f6;cursor:pointer;font-size:13px;">↻ Refresh</button>
            \${this._showColPicker ? html\`
              <div style="position:absolute;right:0;top:38px;z-index:20;background:#1f1f1f;color:#f3f4f6;border:1px solid #333;border-radius:10px;padding:10px;min-width:190px;display:flex;flex-direction:column;gap:6px;box-shadow:0 10px 25px rgba(0,0,0,.45);">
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
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px;border:1px solid #2a2a2a;border-radius:10px;background:#151515;">
            <select .value=\${this._condField} @change=\${(e) => { this._condField = e.target.value; }} style="padding:6px 8px;border:1px solid #333;border-radius:6px;background:#1c1c1c;color:#f3f4f6;font-size:13px;">
              <option value="active">Active</option>
              <option value="priority">Priority</option>
              <option value="state">State</option>
              <option value="number">Number</option>
              <option value="short_description">Short description</option>
            </select>
            <select .value=\${this._condOp} @change=\${(e) => { this._condOp = e.target.value; }} style="padding:6px 8px;border:1px solid #333;border-radius:6px;background:#1c1c1c;color:#f3f4f6;font-size:13px;">
              <option value="=">is</option>
              <option value="!=">is not</option>
              <option value="LIKE">contains</option>
              <option value="STARTSWITH">starts with</option>
            </select>
            <input type="text" placeholder="Value" .value=\${this._condVal} @input=\${(e) => { this._condVal = e.target.value; }} @keydown=\${(e) => { if (e.key === 'Enter') this._addCondition(); }} style="padding:6px 10px;border:1px solid #333;border-radius:6px;background:#1c1c1c;color:#f3f4f6;font-size:13px;min-width:140px;" />
            <button @click=\${() => this._addCondition()} style="padding:6px 12px;border:0;border-radius:6px;background:#38bdf8;color:#0f172a;font-weight:600;cursor:pointer;font-size:13px;">Apply</button>
            <button @click=\${() => this._clearConditions()} style="padding:6px 10px;border:1px solid #333;border-radius:6px;background:transparent;color:#d1d5db;cursor:pointer;font-size:13px;">Clear All</button>
          </div>
        \` : ''}

        \${terms.length > 0 ? html\`
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            \${terms.map((term, i) => html\`
              <span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:3px 10px;border-radius:999px;background:#262626;border:1px solid #3a3a3a;color:#e5e7eb;">
                <span>\${titleCaseTerm(term)}</span>
                <button @click=\${() => this._removeQueryTerm(i)} style="border:0;background:transparent;color:#9ca3af;cursor:pointer;padding:0;font-size:12px;">✕</button>
              </span>
            \`)}
          </div>
        \` : ''}

        \${this._loading
          ? html\`<div style="padding:20px;color:#9ca3af;font-size:14px;">Loading \${this.table} records...</div>\`
          : rows.length === 0
            ? html\`<div style="padding:20px;color:#9ca3af;font-size:14px;">No records found.</div>\`
            : html\`
                <div style="overflow-x:auto;border:1px solid #2a2a2a;border-radius:10px;">
                  <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:left;">
                    <thead>
                      <tr style="border-bottom:1px solid #2a2a2a;color:#9ca3af;background:#181818;">
                        <th style="padding:10px 10px;width:36px;">
                          <button title="Show column filter row" @click=\${() => { this._showColSearch = !this._showColSearch; }} style="border:0;background:transparent;color:\${this._showColSearch ? '#38bdf8' : '#9ca3af'};cursor:pointer;font-size:14px;">🔍</button>
                        </th>
                        \${activeCols.map((c) => html\`
                          <th @click=\${() => this._toggleSort(c.key)} style="padding:12px 12px;cursor:pointer;user-select:none;white-space:nowrap;">
                            \${c.label} \${this._orderBy === c.key ? (this._orderDir === 'ASC' ? '↑' : '↓') : '↕'}
                          </th>
                        \`)}
                      </tr>
                      \${this._showColSearch ? html\`
                        <tr style="border-bottom:1px solid #2a2a2a;background:#151515;">
                          <th></th>
                          \${activeCols.map((c) => html\`
                            <th style="padding:6px 8px;">
                              <input type="text" placeholder="Search..." .value=\${this._colFilters[c.key] || ''} @input=\${(e) => { this._colFilters = { ...this._colFilters, [c.key]: e.target.value }; }} style="width:100%;min-width:80px;padding:4px 6px;border:1px solid #333;border-radius:5px;background:#1c1c1c;color:#f3f4f6;font-size:12px;" />
                            </th>
                          \`)}
                        </tr>
                      \` : ''}
                    </thead>
                    <tbody>
                      \${rows.map((r) => html\`
                        <tr style="border-bottom:1px solid #242424;height:52px;">
                          <td style="padding:10px 10px;">
                            <button title="Edit record" @click=\${() => this._openEdit(r)} style="border:0;background:transparent;color:#9ca3af;cursor:pointer;font-size:14px;">✎</button>
                          </td>
                          \${activeCols.map((c) => {
                            const val = this._val(r, c.key);
                            if (c.key === 'number') {
                              return html\`<td style="padding:10px 12px;font-weight:600;white-space:nowrap;"><a href="#\${this._rawVal(r, 'sys_id')}" @click=\${(e) => { e.preventDefault(); this._openEdit(r); }} style="color:#60a5fa;text-decoration:none;">\${val}</a></td>\`;
                            }
                            if (c.key === 'priority') {
                              return html\`<td style="padding:10px 12px;white-space:nowrap;"><span style="font-size:12px;padding:3px 9px;border-radius:999px;\${priorityBadgeStyle(val)}">\${val}</span></td>\`;
                            }
                            if (c.key === 'caller_id' && val) {
                              return html\`<td style="padding:10px 12px;white-space:nowrap;"><span style="display:inline-flex;align-items:center;gap:8px;"><span style="width:24px;height:24px;border-radius:999px;background:#334155;color:#e2e8f0;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;">\${initials(val)}</span><span>\${val}</span></span></td>\`;
                            }
                            if (c.key === 'opened_at' || c.key === 'sys_updated_on') {
                              return html\`<td style="padding:10px 12px;white-space:nowrap;color:#d1d5db;">\${val}</td>\`;
                            }
                            return html\`<td style="padding:10px 12px;">\${val}</td>\`;
                          })}
                        </tr>
                      \`)}
                    </tbody>
                  </table>
                </div>
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;font-size:12px;color:#9ca3af;padding-top:4px;">
                  <span>Showing \${startIdx}–\${endIdx} of \${this._total}</span>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <button ?disabled=\${currentPage === 1} @click=\${() => { this._offset = 0; this._load(); }} style="padding:4px 8px;border:1px solid #333;border-radius:6px;background:transparent;color:inherit;cursor:pointer;">«</button>
                    <button ?disabled=\${currentPage === 1} @click=\${() => { this._offset = Math.max(0, this._offset - this._limit); this._load(); }} style="padding:4px 8px;border:1px solid #333;border-radius:6px;background:transparent;color:inherit;cursor:pointer;">‹</button>
                    \${Array.from({ length: Math.min(totalPages, 5) }, (_, i) => i + 1).map((p) => html\`
                      <button @click=\${() => { this._offset = (p - 1) * this._limit; this._load(); }} style="padding:4px 9px;border:1px solid \${p === currentPage ? '#60a5fa' : '#333'};border-radius:6px;background:\${p === currentPage ? '#1e3a5f' : 'transparent'};color:\${p === currentPage ? '#fff' : 'inherit'};cursor:pointer;">\${p}</button>
                    \`)}
                    <button ?disabled=\${currentPage >= totalPages} @click=\${() => { this._offset += this._limit; this._load(); }} style="padding:4px 8px;border:1px solid #333;border-radius:6px;background:transparent;color:inherit;cursor:pointer;">›</button>
                    <button ?disabled=\${currentPage >= totalPages} @click=\${() => { this._offset = (totalPages - 1) * this._limit; this._load(); }} style="padding:4px 8px;border:1px solid #333;border-radius:6px;background:transparent;color:inherit;cursor:pointer;">»</button>
                    <select .value=\${String(this._limit)} @change=\${(e) => { this._limit = Number(e.target.value); this._offset = 0; this._load(); }} style="margin-left:8px;padding:4px 6px;border:1px solid #333;border-radius:6px;background:#1c1c1c;color:#f3f4f6;font-size:12px;">
                      <option value="10">10 / page</option>
                      <option value="20">20 / page</option>
                      <option value="50">50 / page</option>
                      <option value="100">100 / page</option>
                    </select>
                  </div>
                </div>
              \`}

        \${this._editRec ? html\`
          <div @click=\${(e) => { if (e.target === e.currentTarget) this._editRec = null; }} style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9998;display:flex;justify-content:flex-end;">
            <div style="width:min(440px,95vw);background:#1c1c1c;color:#f3f4f6;height:100%;padding:24px;border-left:1px solid #333;display:flex;flex-direction:column;gap:14px;overflow:auto;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="font-size:16px;">Edit \${this._val(this._editRec, 'number')}</strong>
                <button @click=\${() => { this._editRec = null; }} style="border:0;background:transparent;color:#9ca3af;font-size:18px;cursor:pointer;">✕</button>
              </div>
              <label style="display:flex;flex-direction:column;gap:4px;font-size:13px;">
                <span style="color:#9ca3af;">Short description</span>
                <input type="text" .value=\${this._editDraft.short_description || ''} @input=\${(e) => { this._editDraft = { ...this._editDraft, short_description: e.target.value }; }} style="padding:8px 10px;border:1px solid #333;border-radius:6px;background:#151515;color:#f3f4f6;" />
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;font-size:13px;">
                <span style="color:#9ca3af;">Priority (1–5)</span>
                <input type="text" .value=\${this._editDraft.priority || ''} @input=\${(e) => { this._editDraft = { ...this._editDraft, priority: e.target.value }; }} style="padding:8px 10px;border:1px solid #333;border-radius:6px;background:#151515;color:#f3f4f6;" />
              </label>
              <div style="margin-top:auto;display:flex;justify-content:flex-end;gap:8px;">
                <button @click=\${() => { this._editRec = null; }} style="padding:8px 14px;border:1px solid #333;border-radius:6px;background:transparent;color:#d1d5db;cursor:pointer;">Cancel</button>
                <button ?disabled=\${this._savingEdit} @click=\${() => this._saveEdit()} style="padding:8px 14px;border:0;border-radius:6px;background:#38bdf8;color:#0f172a;font-weight:700;cursor:pointer;">\${this._savingEdit ? 'Saving...' : 'Update'}</button>
              </div>
            </div>
          </div>
        \` : ''}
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
