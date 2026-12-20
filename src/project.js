import fs from 'node:fs';
import path from 'node:path';

export function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function discoverLuxProject(dirPath) {
  const rootDir = path.resolve(String(dirPath || '.'));
  const aiuxJson = readJsonIfExists(path.join(rootDir, 'aiux.json'));
  const nowConfig = readJsonIfExists(path.join(rootDir, 'now.config.json'));
  const srcDirRel = aiuxJson?.srcDir || 'src/lux';
  const srcDir = path.join(rootDir, srcDirRel);
  if (!fs.existsSync(srcDir)) return null;

  const widgetsDir = path.join(srcDir, 'widgets');
  const pagesDir = path.join(srcDir, 'pages');
  const widgets = fs.existsSync(widgetsDir)
    ? fs.readdirSync(widgetsDir).filter((d) => !d.startsWith('.') && fs.existsSync(path.join(widgetsDir, d, 'index.js')))
    : [];
  const pages = fs.existsSync(pagesDir)
    ? fs.readdirSync(pagesDir).filter((d) => !d.startsWith('.') && fs.existsSync(path.join(pagesDir, d, 'page.js')))
    : [];
  if (!widgets.length && !pages.length) return null;

  return { rootDir, aiuxJson, nowConfig, srcDirRel, srcDir, widgetsDir, pagesDir, widgets, pages };
}

export function selectLuxEntry(discovery, { widget, page } = {}) {
  const { rootDir, aiuxJson, widgetsDir, pagesDir, widgets, pages } = discovery;
  const landingPage = String(aiuxJson?.landing || '').replace(/^\/+/, '');
  let kind;
  let targetName;
  let entryFile;
  let serverScriptFile = null;

  if (widget) {
    const candidate = path.join(widgetsDir, widget, 'index.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux widget "${widget}" not found in ${widgetsDir}. Available: ${widgets.join(', ') || 'none'}`);
    }
    kind = 'widget';
    targetName = widget;
    entryFile = candidate;
    const srv = path.join(widgetsDir, widget, 'server-script.js');
    if (fs.existsSync(srv)) serverScriptFile = srv;
  } else if (page || (pages.length > 0 && (landingPage && pages.includes(landingPage) ? true : !widgets.length))) {
    const chosen = page || (pages.includes(landingPage) ? landingPage : pages[0]);
    const candidate = path.join(pagesDir, chosen, 'page.js');
    if (!fs.existsSync(candidate)) {
      throw new Error(`Lux page "${chosen}" not found in ${pagesDir}. Available: ${pages.join(', ') || 'none'}`);
    }
    kind = 'page';
    targetName = chosen;
    entryFile = candidate;
  } else {
    const chosen = widgets[0];
    kind = 'widget';
    targetName = chosen;
    entryFile = path.join(widgetsDir, chosen, 'index.js');
    const srv = path.join(widgetsDir, chosen, 'server-script.js');
    if (fs.existsSync(srv)) serverScriptFile = srv;
  }

  const rawClient = fs.readFileSync(entryFile, 'utf-8');
  const tagMatch = rawClient.match(/@customElement\(\s*['"]([^'"]+)['"]\s*\)/);
  const tagName = tagMatch ? tagMatch[1] : `jsn-lux-${targetName.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`;
  const rawServer = serverScriptFile ? fs.readFileSync(serverScriptFile, 'utf-8') : '';

  // Pick up compiled Horizon + Tailwind/DaisyUI CSS from dist/client/ when present.
  const distClientDir = path.join(rootDir, 'dist', 'client');
  const compiledCssParts = [];
  if (fs.existsSync(distClientDir)) {
    const cssFiles = fs
      .readdirSync(distClientDir)
      .filter((f) => /^app-(head|tailwind)-.+\.css$/i.test(f))
      .sort();
    for (const file of cssFiles) compiledCssParts.push(fs.readFileSync(path.join(distClientDir, file), 'utf-8'));
  }

  return {
    kind,
    targetName,
    entryFile,
    serverScriptFile,
    rawClient,
    rawServer,
    tagName,
    bodyHtml: `<${tagName}></${tagName}>`,
    compiledCss: compiledCssParts.join('\n'),
    defaultName: (aiuxJson?.basename || targetName).replace(/[^a-z0-9_]+/gi, '_').toLowerCase().slice(0, 40),
    description: aiuxJson?.name ? `${aiuxJson.name} (${targetName})` : targetName,
  };
}

export const FALLBACK_STYLES = `:root { --surface: #ffffff; --text-primary: #111827; --text-tertiary: #6b7280; }
body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f8fafc; color: var(--text-primary); }`;
