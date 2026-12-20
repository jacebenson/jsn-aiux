#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { planDeploy } from '../src/bundle.js';
import { buildProject } from '../src/build.js';
import { deployViaJsn } from '../src/deploy.js';
import { startDevServer } from '../src/dev.js';

const USAGE = `jsn-aiux — AIUX / Web Components companion CLI for jsn

Usage:
  jsn-aiux build [dir] [--out dist]      Build a Lux project with Vite into dist/
  jsn-aiux dev [dir] [--port 3000]       Local Vite dev server with HMR
  jsn-aiux deploy [dir] [options]        Deploy to ServiceNow via jsn

Build Options:
      --out <dir>         Output directory (default: <dir>/dist)
      --widget <name>     Build a specific Lux widget
      --page <name>       Build a specific Lux page
      --json              Output JSON

Deploy Options:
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
    widget: { type: 'string' },
    page: { type: 'string' },
    out: { type: 'string' },
    port: { type: 'string', short: 'p', default: '3000' },
    'dry-run': { type: 'boolean', default: false },
    public: { type: 'boolean', default: false },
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

if (cmd === 'build') {
  try {
    const result = await buildProject({ dir, outDir: values.out, widget: values.widget, page: values.page, write: true });
    if (values.json) {
      console.log(JSON.stringify({
        ok: true,
        target_dir: result.targetDir,
        entry: result.entryPath,
        tag_name: result.tagName,
        files: result.files,
        bytes: result.bytes,
        js_bytes: Buffer.byteLength(result.js, 'utf-8'),
        css_bytes: Buffer.byteLength(result.css || '', 'utf-8'),
        has_server_script: result.hasServerScript,
      }, null, 2));
    } else {
      console.log(`Built ${result.targetName} → ${result.targetDir} (${result.files.join(', ')})`);
    }
  } catch (err) {
    if (values.json) {
      console.error(JSON.stringify({ ok: false, error: err.message }));
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exit(1);
  }
} else if (cmd === 'dev') {
  try {
    const port = Number(values.port) || 3000;
    const { url, serveDir } = await startDevServer({ dir, port });
    console.log(`jsn-aiux dev server running at ${url}`);
    console.log(`Serving: ${serveDir} (Vite HMR enabled, Ctrl+C to stop)`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
} else if (cmd === 'deploy') {

try {
  const plan = await planDeploy({
    dir,
    target: values.target,
    name: values.name,
    description: values.description,
    widget: values.widget,
    page: values.page,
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

  const result = deployViaJsn(plan, extraFlags, { isPublic: values.public });
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const pageNote = result.sp_page ? ` → ${result.sp_page.path}` : '';
    console.log(`${result.action} ${result.table} "${result.name}" (${result.bytes} bytes, sys_id: ${result.sys_id})${pageNote}`);
  }
} catch (err) {
  if (values.json) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
  } else {
    console.error(`Error: ${err.message}`);
  }
  process.exit(1);
}
} else {
  console.error(`Unknown command: ${cmd}\n\n${USAGE}`);
  process.exit(1);
}
