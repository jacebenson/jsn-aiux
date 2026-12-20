import fs from 'node:fs';
import path from 'node:path';
import { resolveLuxProject } from './lux.js';

export const VALID_TARGETS = ['uipage', 'spwidget', 'aiux'];

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function sanitizeName(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * Locate index.html (dist/index.html, index.html, or src/client/index.html),
 * read aiux.json / package.json metadata, and inline local relative JS/CSS
 * into a self-contained HTML string.
 */
export async function resolveBundle(dirPath, options = {}) {
  const rootDir = path.resolve(String(dirPath || '.'));
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Directory not found: ${rootDir}`);
  }

  const lux = await resolveLuxProject(rootDir, options);
  if (lux) return lux;

  const aiuxJson = readJsonIfExists(path.join(rootDir, 'aiux.json'));
  const pkgJson = readJsonIfExists(path.join(rootDir, 'package.json'));

  const candidates = [
    path.join(rootDir, 'dist', 'index.html'),
    path.join(rootDir, 'index.html'),
    path.join(rootDir, 'src', 'client', 'index.html'),
  ];
  const entryPath = candidates.find((p) => fs.existsSync(p));
  if (!entryPath) {
    throw new Error(`No index.html found in ${rootDir}. Build your project first or pass a directory containing index.html.`);
  }

  const baseDir = path.dirname(entryPath);
  const rawHtml = fs.readFileSync(entryPath, 'utf-8');
  const inlinedAssets = [];
  const scriptChunks = [];
  const cssChunks = [];

  const resolveLocalAsset = (ref, kind) => {
    const clean = ref.split(/[?#]/)[0];
    const assetPath = path.resolve(baseDir, clean.replace(/^\//, ''));
    if (!fs.existsSync(assetPath)) {
      throw new Error(`Unresolved local ${kind} "${ref}" in ${entryPath}. Build the artifact with all assets present.`);
    }
    return assetPath;
  };

  const remoteRef = (ref) => /^(https?:)?\/\//i.test(ref);
  const rejectRemote = (ref, kind) => {
    if (remoteRef(ref)) {
      throw new Error(
        `Unsupported external runtime dependency "${ref}" (${kind}) in ${entryPath}. Built artifacts must be self-contained; inline or bundle external resources.`
      );
    }
  };

  let html = rawHtml.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
    (match, href) => {
      rejectRemote(href, 'stylesheet');
      if (href.startsWith('data:')) return match;
      const assetPath = resolveLocalAsset(href, 'stylesheet');
      const css = fs.readFileSync(assetPath, 'utf-8');
      inlinedAssets.push(path.relative(rootDir, assetPath));
      cssChunks.push(css);
      return `<style>\n/*<![CDATA[*/\n${css}\n/*]]>*/\n</style>`;
    }
  );

  // Extract local <script src="..."> into clientScript (for sys_ui_page.client_script,
  // avoiding Jelly XML escaping and ${...} JEXL interpolation) while also keeping
  // a single-file inlinedHtml variant for targets that don't have a separate script field.
  const htmlWithoutLocalScripts = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (match, _before, src) => {
      rejectRemote(src, 'script');
      if (src.startsWith('data:')) return match;
      const assetPath = resolveLocalAsset(src, 'script');
      const js = fs.readFileSync(assetPath, 'utf-8');
      inlinedAssets.push(path.relative(rootDir, assetPath));
      scriptChunks.push(js);
      return '';
    }
  );

  const clientScript = scriptChunks.join('\n\n');
  const styles = cssChunks.join('\n\n');

  // Honest extraction checks: anything still pointing at a local file would be
  // lost when deployed into a single UI Page / SP widget record.
  const localRef = /<(?:link|script)\b[^>]*(?:href|src)=["'](?!https?:|\/\/|data:|#)([^"']+)["'][^>]*>/i;
  const leftoverLocal = htmlWithoutLocalScripts.match(localRef);
  if (leftoverLocal) {
    throw new Error(
      `Unsupported local asset reference ${leftoverLocal[1]} in ${entryPath} (e.g. modulepreload/non-stylesheet link or script). Only local stylesheet links and module scripts are inlined.`
    );
  }
  const remoteTag = /<(?:link|script)\b[^>]*(?:href|src)=["']((?:https?:)?\/\/[^"']+)["'][^>]*>/i;
  const leftoverRemote = rawHtml.match(remoteTag);
  if (leftoverRemote) {
    throw new Error(`Unsupported external runtime dependency "${leftoverRemote[1]}" in ${entryPath}. Built artifacts must be self-contained.`);
  }
  const cssRefRegex = /url\(\s*(['"]?)(?!data:|https?:|\/\/|#)([^'")]+)\1\s*\)/i;
  for (const css of cssChunks) {
    const m = css.match(cssRefRegex);
    if (m) {
      throw new Error(`Unsupported unresolved asset URL "${m[2]}" in stylesheet of ${entryPath}. Inline assets (data: URL) before deploying.`);
    }
  }
  const jsRef = clientScript.match(/(?:^|\n)\s*(?:import|export)\b[^;\n]*?\bfrom\s*["'](\.[^"']+)["']|(?:^|\n)\s*import\s*["'](\.[^"']+)["']/) || clientScript.match(/\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/);
  if (jsRef) {
    throw new Error(`Unsupported relative module import "${jsRef[1] || jsRef[2]}" in client script of ${entryPath}. Deploy a single self-contained bundle.`);
  }

  // Extract inner <body> HTML (without local scripts/styles) for Service Portal widget templates.
  const bodyMatch = htmlWithoutLocalScripts.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = (bodyMatch ? bodyMatch[1] : htmlWithoutLocalScripts).trim();

  html = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (match, before, src, after) => {
      if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:')) return match;
      const assetPath = resolveLocalAsset(src, 'script');
      const js = fs.readFileSync(assetPath, 'utf-8');
      const attrs = `${before} ${after}`.trim();
      const openTag = attrs ? `<script ${attrs}>` : '<script>';
      const safeJs = js.replace(/<\/script>/gi, '<\\/script>');
      return `${openTag}\n${safeJs}\n</script>`;
    }
  );

  const defaultName = sanitizeName(
    aiuxJson?.name || pkgJson?.name || path.basename(rootDir)
  );
  const description = String(
    aiuxJson?.description || pkgJson?.description || 'Deployed by jsn-aiux'
  );

  return {
    rootDir,
    entryPath,
    html,
    htmlWithoutLocalScripts,
    bodyHtml,
    styles,
    clientScript,
    inlinedAssets,
    hasAiuxJson: Boolean(aiuxJson),
    defaultName,
    description,
    bytes: Buffer.byteLength(html, 'utf-8'),
  };
}

/**
 * Wrap modern ES6+/Web Component JS in a pure-ES5 Service Portal widget controller
 * so ServiceNow's server-side ES5 parser never rejects modern syntax, while loading
 * the UTF-8 bundle as a real <script type="module"> in the browser with a once-guard.
 */
export function wrapForSpWidgetClientScript(name, js, tagName = null) {
  const guardKey = `__jsn_aiux_loaded_${sanitizeName(name)}`;
  const b64 = Buffer.from(String(js || ''), 'utf-8').toString('base64');
  const bindData = tagName
    ? [
        '  var c = this;',
        `  setTimeout(function() {`,
        `    var el = document.querySelector("${tagName}");`,
        '    if (el && c && c.data) el.data = c.data;',
        '  }, 0);',
      ]
    : [];
  return [
    'api.controller = function() {',
    ...bindData,
    `  if (window.${guardKey}) return;`,
    `  window.${guardKey} = true;`,
    `  var bin = atob("${b64}");`,
    '  var bytes = new Uint8Array(bin.length);',
    '  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);',
    '  var code = new TextDecoder("utf-8").decode(bytes);',
    '  var s = document.createElement("script");',
    '  s.type = "module";',
    '  s.textContent = code;',
    '  document.head.appendChild(s);',
    '};',
  ].join('\n');
}

/**
 * Escape JS template literal `${` so ServiceNow Jelly/JEXL outputs a literal `${`.
 */
export function escapeJellyJexl(code) {
  return String(code || '').replace(/\$\{/g, () => "${'$'}{");
}

/**
 * Wrap modern ES6+/ESM Web Component JS in a pure-ES5 IIFE for sys_ui_page.client_script
 * so Jelly/JEXL never mangles characters and the browser executes it as <script type="module">.
 */
export function wrapForUiPageClientScript(name, js) {
  const guardKey = `__jsn_aiux_loaded_${sanitizeName(name)}`;
  const b64 = Buffer.from(String(js || ''), 'utf-8').toString('base64');
  // Uses !== instead of < so the script contains zero XML-reserved characters (<, >, &)
  // and works inline inside <j:jelly> on both direct=true and direct=false sys_ui_page.
  return [
    '(function() {',
    `  if (window.${guardKey}) return;`,
    `  window.${guardKey} = true;`,
    `  var bin = atob("${b64}");`,
    '  var bytes = new Uint8Array(bin.length);',
    '  var i = 0;',
    '  while (i !== bin.length) { bytes[i] = bin.charCodeAt(i); i += 1; }',
    '  var code = new TextDecoder("utf-8").decode(bytes);',
    '  var s = document.createElement("script");',
    '  s.type = "module";',
    '  s.textContent = code;',
    '  document.head.appendChild(s);',
    '})();',
  ].join('\n');
}

/**
 * Wrap HTML in a valid ServiceNow Jelly envelope for sys_ui_page (direct=true).
 */
export function wrapForJellyUiPage(html) {
  const withoutDoctype = html.replace(/<!DOCTYPE\s+html\s*>/i, '').trim();
  // Ensure void <meta> and <link> tags are self-closed for XML parsing
  const xmlSafe = withoutDoctype.replace(/<(meta|link|input|br|hr)\b([^>]*?)(?<!\/)>/gi, '<$1$2 />');
  return `<?xml version="1.0" encoding="utf-8" ?>\n<j:jelly trim="false" xmlns:j="jelly:core" xmlns:g="glide" xmlns:j2="null" xmlns:g2="null">\n${xmlSafe}\n</j:jelly>`;
}

export async function planDeploy({ dir = '.', target = 'uipage', name, description, widget, page }) {
  const normalizedTarget = String(target || 'uipage').toLowerCase();
  if (!VALID_TARGETS.includes(normalizedTarget)) {
    throw new Error(`Invalid --target "${target}". Expected one of: ${VALID_TARGETS.join(', ')}`);
  }
  const bundle = await resolveBundle(dir, { widget, page });
  const resolvedName = sanitizeName(name || bundle.defaultName);
  if (!resolvedName) {
    throw new Error('Could not determine a valid --name (1-40 chars of letters, digits, _).');
  }
  return {
    target: normalizedTarget,
    name: resolvedName,
    description: description || bundle.description,
    bundle,
  };
}
