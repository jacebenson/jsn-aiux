import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convertServerScriptToSp, resolveLuxProject } from '../src/lux.js';

describe('lux project support', () => {
  it('converts server-script.js export default function to SP IIFE', () => {
    const raw = `export default function server(data, _options, _input) {\n  data.greeting = 'Hi';\n}`;
    const sp = convertServerScriptToSp(raw);
    assert.match(sp, /^\(function\(\) \{/);
    assert.match(sp, /function server\(data, _options, _input\)/);
    assert.match(sp, /server\(data, options, input\);/);
  });

  it('resolves a src/lux widget and its server-script.js', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsn-aiux-lux-'));
    fs.mkdirSync(path.join(dir, 'src/lux/widgets/hello-world'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'aiux.json'), JSON.stringify({ name: 'My Lux App', basename: 'my-lux-app', srcDir: 'src/lux' }));
    fs.writeFileSync(path.join(dir, 'now.config.json'), JSON.stringify({ scope: 'x_123_lux' }));
    fs.writeFileSync(
      path.join(dir, 'src/lux/widgets/hello-world/index.js'),
      `import {html} from 'lit';\n@customElement('x-123-hello')\nexport default class HelloWidget extends AIUXWidgetElement { render() { return html\`<div>\${this.data?.greeting}</div>\`; } }\n`
    );
    fs.writeFileSync(
      path.join(dir, 'src/lux/widgets/hello-world/server-script.js'),
      `export default function server(data) { data.greeting = 'From Server!'; }`
    );

    const res = resolveLuxProject(dir, { widget: 'hello-world' });
    assert.equal(res.isLuxProject, true);
    assert.equal(res.tagName, 'x-123-hello');
    assert.equal(res.hasServerScript, true);
    assert.match(res.serverScript, /From Server!/);
    assert.match(res.clientScript, /customElements\.define\('x-123-hello', HelloWidget\)/);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});
