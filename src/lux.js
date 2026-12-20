import fs from 'node:fs';
import path from 'node:path';

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Convert an AIUX `server-script.js` (`export default function server(data, options, input) { ... }`)
 * into a Service Portal `sp_widget.script` IIFE.
 */
export function convertServerScriptToSp(rawSource) {
  const src = String(rawSource || '').trim();
  if (!src) return '';

  // Named or anonymous default function export
  const namedMatch = src.match(/export\s+default\s+function\s+([A-Za-z0-9_$]+)\s*\(/);
  if (namedMatch) {
    const fnName = namedMatch[1];
    const body = src.replace(/export\s+default\s+/, '');
    return `(function() {\n${body}\n  ${fnName}(data, options, input);\n})();`;
  }

  const anon = src.replace(/export\s+default\s+function\s*\(/, 'function server(');
  return `(function() {\n${anon}\n  server(data, options, input);\n})();`;
}

/**
 * Discover a Lux Lab (`src/lux`) project and resolve a widget or page entry.
 */
export function resolveLuxProject(dirPath, { widget, page } = {}) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const aiuxJson = readJsonIfExists(path.join(rootDir, 'aiux.json'));
  const nowConfig = readJsonIfExists(path.join(rootDir, 'now.config.json'));
  const srcDirRel = aiuxJson?.srcDir || 'src/lux';
  const srcDir = path.join(rootDir, srcDirRel);

  if (!fs.existsSync(srcDir)) return null;

  const widgetsDir = path.join(srcDir, 'widgets');
  const pagesDir = path.join(srcDir, 'pages');

  const widgets = fs.existsSync(widgetsDir)
    ? fs.readdirSync(widgetsDir).filter((d) => fs.existsSync(path.join(widgetsDir, d, 'index.js')))
    : [];
  const pages = fs.existsSync(pagesDir)
    ? fs.readdirSync(pagesDir).filter((d) => fs.existsSync(path.join(pagesDir, d, 'page.js')))
    : [];

  if (!widgets.length && !pages.length) return null;

  let kind;
  let targetName;
  let entryFile;
  let serverScriptFile = null;

  if (widget || (!page && widgets.length > 0)) {
    const chosen = widget || widgets[0];
    const candidate = path.join(widgetsDir, chosen, 'index.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux widget "${chosen}" not found in ${widgetsDir}. Available: ${widgets.join(', ') || 'none'}`);
    }
    kind = 'widget';
    targetName = chosen;
    entryFile = candidate;
    const srv = path.join(widgetsDir, chosen, 'server-script.js');
    if (fs.existsSync(srv)) serverScriptFile = srv;
  } else {
    const chosen = page || pages[0];
    const candidate = path.join(pagesDir, chosen, 'page.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux page "${chosen}" not found in ${pagesDir}. Available: ${pages.join(', ') || 'none'}`);
    }
    kind = 'page';
    targetName = chosen;
    entryFile = candidate;
  }

  const rawClient = fs.readFileSync(entryFile, 'utf-8');
  const rawServer = serverScriptFile ? fs.readFileSync(serverScriptFile, 'utf-8') : '';

  const tagMatch = rawClient.match(/@customElement\(\s*['"]([^'"]+)['"]\s*\)/);
  const tagName = tagMatch ? tagMatch[1] : `jsn-lux-${targetName.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`;

  const classMatch = rawClient.match(/export\s+default\s+class\s+([A-Za-z0-9_$]+)/);
  const className = classMatch ? classMatch[1] : 'LuxComponent';

  // Strip @servicenow/aiux + lit/decorators imports and TC39 decorators so the component
  // runs directly in modern browsers using Lit from ESM + lightweight AIUX shims.
  const stripped = rawClient
    .replace(/^\s*import\s+[\s\S]*?from\s+['"](?:lit|lit\/decorators\.js|@servicenow\/aiux[^'"]*)['"];?\s*$/gm, '')
    .replace(/^\s*const\s*\{[\s\S]*?\}\s*=\s*decorators;\s*$/gm, '')
    .replace(/^\s*@[A-Za-z0-9_$]+\([^)]*\)\s*$/gm, '')
    .replace(/export\s+default\s+class\s+/, 'class ');

  const browserModule = `import { LitElement, html, css } from 'https://cdn.jsdelivr.net/npm/lit@3/+esm';

class AIUXElement extends LitElement {
  static properties = { data: { type: Object } };
  createRenderRoot() { return this; }
}
class AIUXWidgetElement extends AIUXElement {}
const i18n = { getMessage: (msg) => msg };

${stripped}

if (!customElements.get('${tagName}')) {
  customElements.define('${tagName}', ${className});
}
`;

  const bodyHtml = `<${tagName}></${tagName}>`;

  // Pick up compiled Horizon + Tailwind/DaisyUI CSS from dist/client/ when present
  const distClientDir = path.join(rootDir, 'dist', 'client');
  const compiledCssParts = [];
  if (fs.existsSync(distClientDir)) {
    const cssFiles = fs
      .readdirSync(distClientDir)
      .filter((f) => /^app-(head|tailwind)-.+\.css$/i.test(f))
      .sort(); // app-head-* before app-tailwind-*
    for (const file of cssFiles) {
      compiledCssParts.push(fs.readFileSync(path.join(distClientDir, file), 'utf-8'));
    }
  }

  const fallbackStyles = `:root { --surface: #ffffff; --text-primary: #111827; --text-tertiary: #6b7280; }
body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f8fafc; color: var(--text-primary); }
.flex { display: flex; } .flex-col { flex-direction: column; } .items-center { align-items: center; }
.gap-4 { gap: 1rem; } .p-8 { padding: 2rem; } .text-center { text-align: center; }
.text-4xl { font-size: 2.25rem; line-height: 2.5rem; } .font-bold { font-weight: 700; }
.text-sm { font-size: 0.875rem; } .text-text-primary { color: var(--text-primary); } .text-text-tertiary { color: var(--text-tertiary); }`;

  const styles = compiledCssParts.length > 0 ? compiledCssParts.join('\n') : fallbackStyles;

  const html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || targetName}</title>\n<style>\n${styles}\n</style>\n</head>\n<body>\n${bodyHtml}\n<script type="module">\n${browserModule}\n</script>\n</body>\n</html>`;

  const htmlWithoutLocalScripts = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || targetName}</title>\n<style>\n/*<![CDATA[*/\n${styles}\n/*]]>*/\n</style>\n</head>\n<body>\n${bodyHtml}\n</body>\n</html>`;

  return {
    rootDir,
    entryPath: entryFile,
    isLuxProject: true,
    luxKind: kind,
    luxTarget: targetName,
    tagName,
    scope: nowConfig?.scope || null,
    html,
    htmlWithoutLocalScripts,
    bodyHtml,
    styles,
    clientScript: browserModule,
    serverScript: convertServerScriptToSp(rawServer),
    hasServerScript: Boolean(serverScriptFile),
    inlinedAssets: [path.relative(rootDir, entryFile), ...(serverScriptFile ? [path.relative(rootDir, serverScriptFile)] : [])],
    hasAiuxJson: Boolean(aiuxJson),
    defaultName: (aiuxJson?.basename || targetName).replace(/[^a-z0-9_]+/gi, '_').toLowerCase().slice(0, 40),
    description: aiuxJson?.name ? `${aiuxJson.name} (${targetName})` : targetName,
    bytes: Buffer.byteLength(html, 'utf-8'),
  };
}
