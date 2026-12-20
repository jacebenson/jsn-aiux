import { execFileSync } from 'node:child_process';
import { wrapForJellyUiPage, escapeJellyJexl, wrapForSpWidgetClientScript } from './bundle.js';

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

/**
 * Deploy a planned bundle by delegating Table API calls to `jsn` on $PATH,
 * inheriting jsn's active auth profile, instance URL, and write guards.
 */
export function deployViaJsn(plan, extraJsnFlags = []) {
  if (plan.target === 'aiux') {
    const check = runJsn([
      'records', 'list',
      '--table', 'sys_db_object',
      '--query', 'name=sys_aix_experience',
      '--fields', 'sys_id,name',
      '--limit', '1',
      ...extraJsnFlags,
    ]);
    const rows = check?.data?.records || check?.records || [];
    if (!rows.length) {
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
  const payload = isSp
    ? {
        id: plan.name,
        name: plan.description || plan.name,
        template: `<div class="jsn-aiux-root">\n${plan.bundle.bodyHtml}\n</div>`,
        css: plan.bundle.styles.replace(/\bbody\b/g, '.jsn-aiux-root'),
        client_script: wrapForSpWidgetClientScript(plan.name, plan.bundle.clientScript),
      }
    : {
        name: plan.name,
        description: plan.description,
        direct: 'true',
        html: wrapForJellyUiPage(plan.bundle.htmlWithoutLocalScripts),
        client_script: escapeJellyJexl(plan.bundle.clientScript),
      };

  const existing = runJsn([
    'records', 'list',
    '--table', table,
    '--query', `${keyField}=${plan.name}`,
    '--fields', `sys_id,${keyField}`,
    '--limit', '1',
    ...extraJsnFlags,
  ]);
  const rows = existing?.data?.records || existing?.records || [];
  const existingId = rows[0]?.sys_id;

  const method = existingId ? 'PATCH' : 'POST';
  const endpoint = existingId
    ? `/api/now/table/${table}/${existingId}`
    : `/api/now/table/${table}`;

  const res = runJsn([
    'rest', endpoint,
    '--method', method,
    '--data', JSON.stringify(payload),
    ...extraJsnFlags,
  ]);

  const sysId = res?.data?.result?.sys_id || res?.result?.sys_id || existingId;
  return {
    target: plan.target,
    action: existingId ? 'updated' : 'created',
    table,
    sys_id: sysId,
    name: plan.name,
    bytes: plan.bundle.bytes,
    inlined_assets: plan.bundle.inlinedAssets,
  };
}
