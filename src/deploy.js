import { execFileSync } from 'node:child_process';
import { wrapForJellyUiPage, wrapForUiPageClientScript, wrapForSpWidgetClientScript } from './bundle.js';

function runJsn(args) {
  try {
    const out = execFileSync('jsn', [...args, '--json'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch (err) {
    const raw = (err.stdout || err.stderr || err.message || '').toString().trim();
    try {
      const parsed = JSON.parse(raw);
      const hint = parsed.hint ? `\nHint: ${parsed.hint}` : '';
      throw new Error(`${parsed.error || raw}${hint}`);
    } catch (parseErr) {
      if (parseErr.message && parseErr.message !== raw && !parseErr.message.startsWith('Unexpected')) {
        throw parseErr;
      }
      throw new Error(raw || err.message);
    }
  }
}

function findOne(table, query, fields, extraJsnFlags) {
  const res = runJsn([
    'records', 'list',
    '--table', table,
    '--query', query,
    '--fields', fields,
    '--limit', '1',
    ...extraJsnFlags,
  ]);
  const rows = res?.data?.records || res?.records || [];
  return rows[0] || null;
}

function upsertRecord(table, query, payload, extraJsnFlags) {
  const existing = findOne(table, query, 'sys_id', extraJsnFlags);
  const method = existing?.sys_id ? 'PATCH' : 'POST';
  const endpoint = existing?.sys_id
    ? `/api/now/table/${table}/${existing.sys_id}`
    : `/api/now/table/${table}`;
  const res = runJsn([
    'rest', endpoint,
    '--method', method,
    '--data', JSON.stringify(payload),
    ...extraJsnFlags,
  ]);
  const sysId = res?.data?.result?.sys_id || res?.result?.sys_id || existing?.sys_id;
  return { sys_id: sysId, action: existing?.sys_id ? 'updated' : 'created' };
}

function ensureSpPage(plan, widgetSysId, { isPublic = false }, extraJsnFlags) {
  const pagePayload = {
    id: plan.name,
    title: plan.description || plan.name,
    css: 'section.page, main.body, .container-fluid, .row, .col-md-12 { padding: 0 !important; margin: 0 !important; border: 0 !important; }',
    ...(isPublic ? { public: 'true' } : {}),
  };
  const page = upsertRecord('sp_page', `id=${plan.name}`, pagePayload, extraJsnFlags);

  let container = findOne('sp_container', `sp_page=${page.sys_id}`, 'sys_id', extraJsnFlags);
  if (!container) {
    container = upsertRecord('sp_container', `sp_page=${page.sys_id}`, {
      sp_page: page.sys_id,
      order: '1',
      width: 'container-fluid',
    }, extraJsnFlags);
  }

  let row = findOne('sp_row', `sp_container=${container.sys_id}`, 'sys_id', extraJsnFlags);
  if (!row) {
    row = upsertRecord('sp_row', `sp_container=${container.sys_id}`, {
      sp_container: container.sys_id,
      order: '1',
    }, extraJsnFlags);
  }

  let col = findOne('sp_column', `sp_row=${row.sys_id}`, 'sys_id', extraJsnFlags);
  if (!col) {
    col = upsertRecord('sp_column', `sp_row=${row.sys_id}`, {
      sp_row: row.sys_id,
      order: '1',
      size: '12',
    }, extraJsnFlags);
  }

  const inst = upsertRecord(
    'sp_instance',
    `sp_column=${col.sys_id}^sp_widget=${widgetSysId}`,
    { sp_column: col.sys_id, sp_widget: widgetSysId, order: '1' },
    extraJsnFlags
  );

  return { page_sys_id: page.sys_id, instance_sys_id: inst.sys_id, path: `/sp?id=${plan.name}` };
}

/**
 * Deploy a planned bundle by delegating Table API calls to `jsn` on $PATH,
 * inheriting jsn's active auth profile, instance URL, and write guards.
 */
export function deployViaJsn(plan, extraJsnFlags = [], options = {}) {
  if (plan.target === 'aiux') {
    const row = findOne('sys_db_object', 'name=sys_aix_experience', 'sys_id,name', extraJsnFlags);
    if (!row) {
      throw new Error(
        'Target instance lacks sys_aix_experience (AIUX/Lux runtime requires Zurich P12+ / Australia P5+). Re-run with --target uipage or --target spwidget.'
      );
    }
    throw new Error(
      'Instance supports native AIUX (sys_aix_experience found). Run `now-sdk build && now-sdk install` for native AIUX, or use `--target uipage` for a standalone UI Page.'
    );
  }

  const isSp = plan.target === 'spwidget';
  const table = isSp ? 'sp_widget' : 'sys_ui_page';
  const keyField = isSp ? 'id' : 'name';
  const spCss = `${plan.bundle.styles.replace(/:root\b|\bbody\b/g, '.jsn-aiux-root')}\n.jsn-aiux-root h1, .jsn-aiux-root h2, .jsn-aiux-root h3, .jsn-aiux-root strong { color: inherit; }`;
  const payload = isSp
    ? {
        id: plan.name,
        name: plan.description || plan.name,
        ...(options.isPublic ? { public: 'true' } : {}),
        template: `<style>\n${spCss}\n</style>\n<div class="jsn-aiux-root">\n${plan.bundle.bodyHtml}\n</div>`,
        css: '',
        ...(plan.bundle.serverScript ? { script: plan.bundle.serverScript } : {}),
        client_script: wrapForSpWidgetClientScript(plan.name, plan.bundle.clientScript, plan.bundle.tagName || null),
      }
    : {
        name: plan.name,
        description: plan.description,
        direct: 'true',
        html: wrapForJellyUiPage(
          plan.bundle.htmlWithoutLocalScripts.replace(
            /<\/body>/i,
            `<script>\n${wrapForUiPageClientScript(plan.name, plan.bundle.clientScript)}\n</script>\n</body>`
          )
        ),
        client_script: '',
      };

  const { sys_id: sysId, action } = upsertRecord(table, `${keyField}=${plan.name}`, payload, extraJsnFlags);

  const result = {
    target: plan.target,
    action,
    table,
    sys_id: sysId,
    name: plan.name,
    bytes: plan.bundle.bytes,
    inlined_assets: plan.bundle.inlinedAssets,
  };

  if (isSp) {
    result.sp_page = ensureSpPage(plan, sysId, { isPublic: options.isPublic }, extraJsnFlags);
  }

  return result;
}
