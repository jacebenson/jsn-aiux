import { execFileSync } from 'node:child_process';

function runJsn(args) {
  const out = execFileSync('jsn', [...args, '--json'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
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
    ? { id: plan.name, name: plan.name, template: plan.bundle.html }
    : { name: plan.name, description: plan.description, direct: 'true', html: plan.bundle.html };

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
    'rest', method, endpoint,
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
