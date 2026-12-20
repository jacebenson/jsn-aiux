import path from 'node:path';
import { buildProject } from './build.js';
import { FALLBACK_STYLES, discoverLuxProject, selectLuxEntry } from './project.js';

/**
 * Convert an AIUX `server-script.js` (`export default function server(data, options, input) { ... }`)
 * into a Service Portal `sp_widget.script` IIFE.
 */
export function convertServerScriptToSp(rawSource) {
  const src = String(rawSource || '').trim();
  if (!src) return '';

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
export async function resolveLuxProject(dirPath, { widget, page } = {}) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const discovery = discoverLuxProject(rootDir);
  if (!discovery) return null;
  const aiuxJson = discovery.aiuxJson;
  const entry = selectLuxEntry(discovery, { widget, page });

  const built = await buildProject({ dir: rootDir, widget, page, write: false });
  const browserModule = built.js;
  const compiledCss = entry.compiledCss;
  const stylesParts = [];
  if (compiledCss) stylesParts.push(compiledCss);
  else stylesParts.push(FALLBACK_STYLES);
  if (built.css) stylesParts.push(built.css);
  const styles = stylesParts.join('\n');

  const html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || entry.targetName}</title>\n<style>\n${styles}\n</style>\n</head>\n<body>\n${entry.bodyHtml}\n<script type="module">\n${browserModule}\n</script>\n</body>\n</html>`;

  const htmlWithoutLocalScripts = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${aiuxJson?.name || entry.targetName}</title>\n<style>\n/*<![CDATA[*/\n${styles}\n/*]]>*/\n</style>\n</head>\n<body>\n${entry.bodyHtml}\n</body>\n</html>`;

  return {
    rootDir,
    entryPath: entry.entryFile,
    isLuxProject: true,
    luxKind: entry.kind,
    luxTarget: entry.targetName,
    tagName: entry.tagName,
    scope: discovery.nowConfig?.scope || null,
    html,
    htmlWithoutLocalScripts,
    bodyHtml: entry.bodyHtml,
    styles,
    clientScript: browserModule,
    serverScript: convertServerScriptToSp(entry.rawServer),
    hasServerScript: Boolean(entry.serverScriptFile),
    inlinedAssets: [
      path.relative(rootDir, entry.entryFile),
      ...(entry.serverScriptFile ? [path.relative(rootDir, entry.serverScriptFile)] : []),
      ...(built.css ? ['dist/app.css'] : []),
    ],
    hasAiuxJson: Boolean(aiuxJson),
    defaultName: entry.defaultName,
    description: entry.description,
    bytes: Buffer.byteLength(html, 'utf-8'),
  };
}
