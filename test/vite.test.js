import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildProject } from '../src/build.js';
import { resolveBundle, planDeploy } from '../src/bundle.js';
import { startDevServer } from '../src/dev.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binPath = path.join(repoRoot, 'bin', 'jsn-aiux.js');

function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
  }
}

function linkLit(dir) {
  const nm = path.join(dir, 'node_modules');
  fs.mkdirSync(nm, { recursive: true });
  fs.symlinkSync(path.join(repoRoot, 'node_modules', 'lit'), path.join(nm, 'lit'), 'dir');
  for (const pkg of ['@lit', '@lit-labs', 'lit-html', 'lit-element', '@types']) {
    const src = path.join(repoRoot, 'node_modules', pkg);
    if (fs.existsSync(src) && !fs.existsSync(path.join(nm, pkg))) {
      fs.symlinkSync(src, path.join(nm, pkg), 'dir');
    }
  }
}

function makeFixture(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsn-aiux-vite-'));
  writeFiles(dir, {
    'aiux.json': JSON.stringify({ name: 'Fixture App', basename: 'fixture_app', srcDir: 'src/lux', landing: 'home' }),
    'src/lux/widgets/widget-one/index.js': `import './widget.css';
import iconUrl from './icon.svg';
import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { AIUXWidgetElement, decorators } from '@servicenow/aiux/aiux-components-core';
import { i18n } from '@servicenow/aiux/aiux-services';
const { name } = decorators;
@customElement('fixture-widget')
@name('Fixture Widget')
export default class FixtureWidget extends AIUXWidgetElement {
  render() { return html\`<div class="fw" data-icon=\${iconUrl}>\${this.data?.message || ''}\${i18n.getMessage('hi')}</div>\`; }
}
`,
    'src/lux/widgets/widget-one/widget.css': `.fw { color: rgb(1, 2, 3); background-image: url("./icon.svg"); }`,
    'src/lux/widgets/widget-one/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="#38bdf8"/></svg>',
    'src/lux/widgets/widget-one/server-script.js': `export default function server(data) { data.message = 'From Server'; }`,
    ...extra,
  });
  linkLit(dir);
  return dir;
}

describe('Vite build pipeline', () => {
  it('builds a self-contained artifact with CSS, SVG and legacy decorators', async () => {
    const dir = makeFixture();
    try {
      const result = await buildProject({ dir, write: true });
      const html = fs.readFileSync(path.join(dir, 'dist', 'index.html'), 'utf-8');
      assert.match(result.indexHtml, /<script type="module" src="\.\/app\.js"><\/script>/);
      assert.match(html, /<link rel="stylesheet" href="\.\/app\.css">/);
      assert.doesNotMatch(html, /\\n<link/);
      assert.match(html, /\n<link rel="stylesheet" href="\.\/app\.css">/);
      assert.doesNotMatch(html, /https?:\/\//);
      assert.match(html, /<title>Fixture App<\/title>/);

      const js = fs.readFileSync(path.join(dir, 'dist', 'app.js'), 'utf-8');
      assert.doesNotMatch(js, /@customElement\s*\(/);
      assert.doesNotMatch(js, /@name\s*\(/);
      assert.doesNotMatch(js, /from\s+["']lit["']/);
      assert.doesNotMatch(js, /@servicenow\/aiux/);
      assert.match(js, /customElements\.define/);
      assert.match(js, /fixture-widget/);
      assert.match(js, /data:image\/svg\+xml/);

      const css = fs.readFileSync(path.join(dir, 'dist', 'app.css'), 'utf-8');
      assert.match(css, /rgb\(1, 2, 3\)/);
      assert.match(css, /data:image\/svg\+xml/);
      assert.doesNotMatch(css, /url\(["']?\.\/icon\.svg/);

      const bundle = await resolveBundle(path.join(dir, 'dist'));
      assert.equal(bundle.defaultName, 'fixture_app');
      assert.ok(bundle.clientScript.includes('customElements.define'));
      assert.ok(bundle.clientScript.includes('fixture-widget'));
      assert.ok(bundle.styles.includes('rgb(1, 2, 3)'));
      assert.deepEqual([...bundle.inlinedAssets].sort(), ['app.css', 'app.js']);
      assert.doesNotMatch(bundle.htmlWithoutLocalScripts, /<script[^>]+src="\.\/app\.js"/);

      const plan = await planDeploy({ dir: path.join(dir, 'dist'), target: 'uipage' });
      assert.equal(plan.name, 'fixture_app');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps Lux source deployment working without esbuild', async () => {
    const dir = makeFixture();
    try {
      const plan = await planDeploy({ dir, target: 'spwidget', widget: 'widget-one' });
      assert.equal(plan.bundle.tagName, 'fixture-widget');
      assert.equal(plan.bundle.hasServerScript, true);
      assert.match(plan.bundle.serverScript, /From Server/);
      assert.match(plan.bundle.clientScript, /fixture-widget/);
      assert.match(plan.bundle.styles, /rgb\(1, 2, 3\)/);
      assert.ok(plan.bundle.inlinedAssets.includes('dist/app.css'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails honestly when lit is not installed locally', async () => {
    const dir = makeFixture();
    try {
      fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
      await assert.rejects(() => buildProject({ dir, write: false }), /lit/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails honestly on unresolved / external runtime dependencies', async () => {
    const dir = makeFixture({
      'src/lux/widgets/widget-one/index.js': `import { html } from 'lit';
import 'https://cdn.example.com/some-lib.js';
export default class X { render() { return html\`<div></div>\`; } }`,
    });
    try {
      await assert.rejects(() => buildProject({ dir, write: false }), /external|remote|unresolved/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const dir2 = makeFixture({
      'src/lux/widgets/widget-one/index.js': `import { html } from 'lit';
import './does-not-exist.js';
export default class X { render() { return html\`<div></div>\`; } }`,
    });
    try {
      await assert.rejects(() => buildProject({ dir: dir2, write: false }), /does-not-exist|resolve/i);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('rejects built artifacts with unresolved local assets', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsn-aiux-artifact-'));
    try {
      writeFiles(dir, {
        'index.html': '<html><head><link rel="stylesheet" href="./missing.css"></head><body><x-y></x-y></body></html>',
      });
      await assert.rejects(() => resolveBundle(dir), /missing\.css|unresolved/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves a Lux dev shell through Vite with transformed modules and HMR client', async () => {
    const dir = makeFixture();
    let started;
    try {
      started = await startDevServer({ dir, port: 0 });
      assert.equal(started.isLux, true);
      const html = await (await fetch(started.url)).text();
      assert.match(html, /@vite\/client/);
      assert.match(html, /fixture-widget/);
      assert.match(html, /Fixture App/);

      const mod = await (await fetch(`${started.url}/src/lux/widgets/widget-one/index.js`)).text();
      assert.doesNotMatch(mod, /@customElement\s*\(/);
      assert.match(mod, /customElements|_decorate/);
      assert.doesNotMatch(mod, /@servicenow\/aiux/);
      const cssRes = await fetch(`${started.url}/src/lux/widgets/widget-one/widget.css`);
      assert.equal(cssRes.status, 200);
    } finally {
      if (started) await new Promise((resolve) => started.server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves a built dist directory through Vite dev server', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsn-aiux-dist-'));
    try {
      writeFiles(dir, {
        'dist/index.html': '<html><body><aiux-arcade></aiux-arcade></body></html>',
        'dist/app.js': 'console.log("ok");',
      });
      const started = await startDevServer({ dir, port: 0 });
      try {
        const html = await (await fetch(started.url)).text();
        assert.match(html, /<aiux-arcade><\/aiux-arcade>/);
        assert.match(html, /@vite\/client/);
      } finally {
        await new Promise((resolve) => started.server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI builds and deploy dry-run consumes the Vite artifact', () => {
    const dir = makeFixture();
    try {
      const build = spawnSync(process.execPath, [binPath, 'build', dir, '--json'], {
        encoding: 'utf-8',
        env: { ...process.env, JSN_NO_VERSION_CHECK: '1', JSN_NO_SKILL_CHECK: '1' },
      });
      assert.equal(build.status, 0, build.stderr);
      const out = JSON.parse(build.stdout);
      assert.equal(out.target_dir, path.join(dir, 'dist'));
      assert.ok(out.files.includes('dist/index.html'));

      const deploy = spawnSync(process.execPath, [binPath, 'deploy', path.join(dir, 'dist'), '--target', 'uipage', '--dry-run', '--json'], {
        encoding: 'utf-8',
        env: { ...process.env, JSN_NO_VERSION_CHECK: '1', JSN_NO_SKILL_CHECK: '1' },
      });
      assert.equal(deploy.status, 0, deploy.stderr);
      const plan = JSON.parse(deploy.stdout);
      assert.equal(plan.dry_run, true);
      assert.equal(plan.name, 'fixture_app');
      assert.ok(plan.inlined_assets.includes('app.js'));
      assert.ok(plan.inlined_assets.includes('app.css'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
