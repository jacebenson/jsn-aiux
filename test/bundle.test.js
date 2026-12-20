import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBundle, planDeploy } from '../src/bundle.js';
import { startDevServer } from '../src/dev.js';

function makeTempProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsn-aiux-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
  }
  return dir;
}

describe('jsn-aiux bundle', () => {
  it('inlines local CSS and JS assets from dist/index.html', async () => {
    const dir = makeTempProject({
      'aiux.json': JSON.stringify({ name: 'aiux-arcade', description: 'Arcade' }),
      'dist/index.html': '<html><head><link rel="stylesheet" href="./app.css"></head><body><aiux-arcade></aiux-arcade><script type="module" src="./app.js"></script></body></html>',
      'dist/app.css': 'body { color: white; }',
      'dist/app.js': 'console.log("</script>ok");',
    });

    const bundle = await resolveBundle(dir);
    assert.equal(bundle.defaultName, 'aiux_arcade');
    assert.equal(bundle.hasAiuxJson, true);
    assert.equal(bundle.inlinedAssets.length, 2);
    assert.match(bundle.html, /<style>\n\/\*<!\[CDATA\[\*\/\nbody \{ color: white; \}\n\/\*\]\]>\*\/\n<\/style>/);
    assert.match(bundle.html, /<\\\/script>/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('validates target names in planDeploy', async () => {
    const dir = makeTempProject({ 'index.html': '<h1>Hi</h1>' });
    const plan = await planDeploy({ dir, target: 'uipage', name: 'my-app' });
    assert.equal(plan.name, 'my_app');
    await assert.rejects(() => planDeploy({ dir, target: 'bogus' }), /Invalid --target/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('startDevServer serves index.html with live-reload snippet', async () => {
    const dir = makeTempProject({
      'dist/index.html': '<html><body><aiux-arcade></aiux-arcade></body></html>',
    });
    const { server, url } = await startDevServer({ dir, port: 0 });
    try {
      const res = await fetch(url);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.match(body, /<aiux-arcade><\/aiux-arcade>/);
      assert.match(body, /\/__jsn_aiux_reload/);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
