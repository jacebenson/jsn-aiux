import fs from 'node:fs';
import path from 'node:path';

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
export function resolveBundle(dirPath) {
  const rootDir = path.resolve(String(dirPath || '.'));
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Directory not found: ${rootDir}`);
  }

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

  let html = rawHtml.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
    (match, href) => {
      if (/^(https?:)?\/\//i.test(href) || href.startsWith('data:')) return match;
      const assetPath = path.resolve(baseDir, href.replace(/^\//, ''));
      if (!fs.existsSync(assetPath)) return match;
      const css = fs.readFileSync(assetPath, 'utf-8');
      inlinedAssets.push(path.relative(rootDir, assetPath));
      return `<style>\n${css}\n</style>`;
    }
  );

  html = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (match, before, src, after) => {
      if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:')) return match;
      const assetPath = path.resolve(baseDir, src.replace(/^\//, ''));
      if (!fs.existsSync(assetPath)) return match;
      const js = fs.readFileSync(assetPath, 'utf-8');
      inlinedAssets.push(path.relative(rootDir, assetPath));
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
    inlinedAssets,
    hasAiuxJson: Boolean(aiuxJson),
    defaultName,
    description,
    bytes: Buffer.byteLength(html, 'utf-8'),
  };
}

export function planDeploy({ dir = '.', target = 'uipage', name, description }) {
  const normalizedTarget = String(target || 'uipage').toLowerCase();
  if (!VALID_TARGETS.includes(normalizedTarget)) {
    throw new Error(`Invalid --target "${target}". Expected one of: ${VALID_TARGETS.join(', ')}`);
  }
  const bundle = resolveBundle(dir);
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
