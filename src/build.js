import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { discoverLuxProject, selectLuxEntry } from './project.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_DIR = here;
export const SHIM_CORE = path.join(here, 'shims', 'aiux-components-core.js');
export const SHIM_SERVICES = path.join(here, 'shims', 'aiux-services.js');

/**
 * Shared Vite config pieces for dev and build. Vite 8's Oxc transform skips
 * plain .js by default, so legacy Lit decorators must be explicitly enabled;
 * otherwise the built module ships raw `@customElement` syntax.
 */
export function sharedViteConfig(rootDir) {
  return {
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    oxc: {
      decorator: { legacy: true },
      include: /\.[jt]sx?$/,
      exclude: [],
    },
    resolve: {
      alias: [
        { find: /^@servicenow\/aiux\/(?:aiux-)?components-core(?:\.js)?$/, replacement: SHIM_CORE },
        { find: /^@servicenow\/aiux\/(?:aiux-)?services(?:\.js)?$/, replacement: SHIM_SERVICES },
        { find: /^@servicenow\/aiux\/.*components-core.*$/, replacement: SHIM_CORE },
        { find: /^@servicenow\/aiux(?:\/.*)?$/, replacement: SHIM_SERVICES },
      ],
      dedupe: ['lit', 'lit-html', 'lit-element', '@lit/reactive-element'],
    },
  };
}

function assertLocalLit(rootDir) {
  try {
    const req = createRequire(path.join(rootDir, 'package.json'));
    req.resolve('lit');
  } catch {
    throw new Error(
      `Lit is not resolvable from ${rootDir}. Install "lit" locally (npm install lit) before building; remote CDN fallbacks are not supported for self-contained artifacts.`
    );
  }
}

function assertSelfContainedBundle(chunk, assets) {
  const externalRef = [
    ...(chunk.imports || []),
    ...(chunk.dynamicImports || []),
  ].find((ref) => /^(https?:)?\/\//i.test(ref));
  const remoteImport = chunk.code.match(/(?:^|\n)\s*(?:import|export)\b[^;\n]*?\bfrom\s*["'](https?:|\/\/)[^"']+["']|(?:^|\n)\s*import\s*["'](https?:|\/\/)[^"']+["']/);
  if (externalRef || remoteImport) {
    throw new Error(`Unsupported external/remote runtime dependency in built artifact: ${externalRef || remoteImport[0].trim()}`);
  }
  if (chunk.imports?.length || chunk.dynamicImports?.length) {
    throw new Error(
      `Unsupported code-split/dynamic import in built artifact (${[...(chunk.imports || []), ...(chunk.dynamicImports || [])].join(', ')}). A single self-contained bundle is required.`
    );
  }
  const relativeStatic = chunk.code.match(/(?:^|\n)\s*(?:import|export)\b[^;\n]*?\bfrom\s*["'](\.[^"']+)["']|(?:^|\n)\s*import\s*["'](\.[^"']+)["']/);
  if (relativeStatic) {
    throw new Error(`Unsupported relative module import left in built artifact: ${relativeStatic[0].trim()}`);
  }
  const dynamicLocal = chunk.code.match(/\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/);
  if (dynamicLocal) {
    throw new Error(`Unsupported dynamic import left in built artifact: ${dynamicLocal[0]}`);
  }
  const unresolved = assets.find((a) => !/\.css$/i.test(a.fileName));
  if (unresolved) {
    throw new Error(
      `Unsupported emitted runtime asset "${unresolved.fileName}": the artifact must be self-contained (inline images/fonts/assets).`
    );
  }
}

/**
 * Build a Lux widget/page with Vite into a deployable single-file-JS artifact
 * (dist/index.html + ./app.js + optional ./app.css) that native `jsn aiux deploy`
 * and jsn-aiux's own extractor can consume.
 */
export async function buildProject({ dir = '.', outDir, widget, page, write = true } = {}) {
  const rootDir = path.resolve(String(dir || '.'));
  if (!fs.existsSync(rootDir)) throw new Error(`Directory not found: ${rootDir}`);
  const discovery = discoverLuxProject(rootDir);
  if (!discovery) throw new Error(`No Lux project found in ${rootDir} (expected src/lux widgets or pages).`);
  const entry = selectLuxEntry(discovery, { widget, page });
  assertLocalLit(rootDir);

  let rawOutput;
  try {
    rawOutput = await build({
      ...sharedViteConfig(rootDir),
      build: {
        write: false,
        target: 'es2022',
        minify: false,
        cssCodeSplit: false,
        assetsInlineLimit: Number.MAX_SAFE_INTEGER,
        lib: {
          entry: entry.entryFile,
          formats: ['es'],
          fileName: () => 'app.js',
          cssFileName: 'app',
        },
        rollupOptions: {
          output: { codeSplitting: false },
        },
      },
    });
  } catch (err) {
    throw new Error(`Vite build failed for ${entry.entryFile}: ${err.message}`);
  }

  const results = Array.isArray(rawOutput) ? rawOutput : [rawOutput];
  const outputs = results.flatMap((r) => r?.output || []);
  const chunks = outputs.filter((o) => o.type === 'chunk');
  const assets = outputs.filter((o) => o.type === 'asset');
  if (chunks.length !== 1) {
    throw new Error(`Expected exactly one self-contained JS chunk, got ${chunks.length}.`);
  }
  const chunk = chunks[0];
  assertSelfContainedBundle(chunk, assets);
  const js = chunk.code;
  if (/@(?:customElement|property|state)\s*\(/.test(js)) {
    throw new Error('Built bundle still contains untransformed legacy decorators.');
  }
  const cssAsset = assets.find((a) => /\.css$/i.test(a.fileName));
  const css = cssAsset ? String(cssAsset.source) : '';

  const aiuxJson = discovery.aiuxJson || {};
  const title = aiuxJson.name || entry.targetName;
  const linkTag = css ? '\\n<link rel="stylesheet" href="./app.css">' : '';
  const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>${linkTag}
</head>
<body>
${entry.bodyHtml}
<script type="module" src="./app.js"></script>
</body>
</html>
`;
  const targetDir = path.resolve(String(outDir || path.join(rootDir, 'dist')));
  const targetIndex = path.join(targetDir, 'index.html');
  const targetJs = path.join(targetDir, 'app.js');
  const targetCss = path.join(targetDir, 'app.css');
  const files = ['dist/index.html', 'dist/app.js'];
  if (css) files.push('dist/app.css');

  if (write) {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetIndex, indexHtml, 'utf-8');
    fs.writeFileSync(targetJs, js, 'utf-8');
    if (css) fs.writeFileSync(targetCss, css, 'utf-8');
    else if (fs.existsSync(targetCss)) fs.rmSync(targetCss, { force: true });
    // Copy artifact metadata so built-only deploy has the same default name/title.
    const distMeta = {
      name: aiuxJson.name || entry.targetName,
      basename: aiuxJson.basename || entry.defaultName,
      description: aiuxJson.description || entry.description,
      source: entry.kind,
      target: entry.targetName,
      tagName: entry.tagName,
    };
    fs.writeFileSync(path.join(targetDir, 'aiux.json'), JSON.stringify(distMeta, null, 2) + '\n', 'utf-8');
    files.push('dist/aiux.json');
  }

  return {
    rootDir,
    outDir: targetDir,
    targetDir,
    entryPath: entry.entryFile,
    entryFile: entry.entryFile,
    kind: entry.kind,
    targetName: entry.targetName,
    tagName: entry.tagName,
    bodyHtml: entry.bodyHtml,
    indexHtml,
    js,
    css,
    files: write ? files : files.map((f) => f.replace(/^dist\//, '')),
    bytes: Buffer.byteLength(indexHtml, 'utf-8') + Buffer.byteLength(js, 'utf-8') + Buffer.byteLength(css, 'utf-8'),
    compiledCss: entry.compiledCss,
    defaultName: entry.defaultName,
    description: entry.description,
    hasServerScript: Boolean(entry.serverScriptFile),
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}
