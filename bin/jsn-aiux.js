#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { planDeploy } from '../src/bundle.js';
import { deployViaJsn } from '../src/deploy.js';

const USAGE = `jsn-aiux — AIUX / Web Components companion CLI for jsn

Usage:
  jsn-aiux deploy [dir] [options]

Options:
  -t, --target <target>   uipage (default, PDI-safe), spwidget, or aiux
  -n, --name <name>       Target record name / endpoint
  -d, --description <str> Record description
      --dry-run           Print deployment plan without writing to ServiceNow
      --json              Output JSON
  -h, --help              Show help
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  strict: false,
  options: {
    target: { type: 'string', short: 't', default: 'uipage' },
    name: { type: 'string', short: 'n' },
    description: { type: 'string', short: 'd' },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
    instance: { type: 'string' },
    'expect-scope': { type: 'string' },
    'expect-update-set': { type: 'string' },
  },
});

if (values.help || positionals.length === 0) {
  console.log(USAGE);
  process.exit(0);
}

const [cmd, dir = '.'] = positionals;
if (cmd !== 'deploy') {
  console.error(`Unknown command: ${cmd}\n\n${USAGE}`);
  process.exit(1);
}

try {
  const plan = planDeploy({
    dir,
    target: values.target,
    name: values.name,
    description: values.description,
  });

  if (values['dry-run']) {
    const out = {
      dry_run: true,
      target: plan.target,
      name: plan.name,
      entry: plan.bundle.entryPath,
      bytes: plan.bundle.bytes,
      inlined_assets: plan.bundle.inlinedAssets,
      has_aiux_json: plan.bundle.hasAiuxJson,
    };
    console.log(values.json ? JSON.stringify(out, null, 2) : `Dry run: ${plan.name} (${plan.bundle.bytes} bytes) → ${plan.target}`);
    process.exit(0);
  }

  const extraFlags = [];
  if (values.instance) extraFlags.push('--instance', values.instance);
  if (values['expect-scope']) extraFlags.push('--expect-scope', values['expect-scope']);
  if (values['expect-update-set']) extraFlags.push('--expect-update-set', values['expect-update-set']);

  const result = deployViaJsn(plan, extraFlags);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`${result.action} ${result.table} "${result.name}" (${result.bytes} bytes, sys_id: ${result.sys_id})`);
  }
} catch (err) {
  if (values.json) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
  } else {
    console.error(`Error: ${err.message}`);
  }
  process.exit(1);
}
