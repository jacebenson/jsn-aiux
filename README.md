# jsn-aiux

Standalone AIUX / Web Components companion CLI for `jsn`.

Build your Web Component / AIUX project once, then deploy it to whichever target your ServiceNow instance supports:

- `--target uipage` *(default)* — self-contained `sys_ui_page` (`direct=true`), works on every PDI today.
- `--target spwidget` — wraps the bundle in an `sp_widget`.
- `--target aiux` — checks for `sys_aix_experience` (Zurich P12+ / Australia P5+) and guides native `now-sdk` deployment.

## Usage

```bash
# Build a Lux project with Vite into dist/ (index.html + app.js + optional app.css/aiux.json)
jsn-aiux build ./my-app

# Preview locally through the Vite dev server with HMR (http://localhost:3000)
jsn-aiux dev ./my-app --port 3000

# Preview the deployment plan
jsn-aiux deploy ./my-app --target uipage --dry-run

# Deploy to your active jsn instance (inherits jsn auth & guards)
jsn-aiux deploy ./my-app --target uipage
jsn-aiux deploy ./my-app --target spwidget

# Deploy the built artifact (same flags also work on ./my-app directly)
jsn-aiux deploy ./my-app/dist --target uipage
```

## Vite build pipeline

`jsn-aiux build` (and Lux deployment/dev resolution) uses Vite with a tool-local config:

- Plain `.js` legacy decorators are transformed via Vite 8's Oxc opt-in (`legacy: true`).
- `@servicenow/aiux/aiux-components-core` and `@servicenow/aiux/aiux-services` resolve to bundled local shims.
- `lit` must be installed locally in the project (`npm install lit`); the build fails rather than falling back to a CDN, so deployed artifacts have no external runtime dependencies.
- CSS imported from JS is emitted as `app.css`; SVG/images/fonts are inlined as data URLs and referenced from CSS/JS.
- Output is a single self-contained ES module (`app.js`) plus `dist/index.html` and `dist/aiux.json` metadata. Native JS deployment (`jsn aiux deploy`) can consume that built artifact when your installed `jsn` provides the native command — check your `jsn` version/help; do not assume it is released yet. Until then use `jsn-aiux deploy`.
- `jsn-aiux deploy` keeps its existing direct-to-`jsn` deployment path for both Lux source and built `dist/` directories; it does not shell back into `jsn aiux`, so there is no recursion when the native command exists.
- Unsupported cases fail explicitly instead of producing a broken artifact: missing local `lit`, unresolved imports, remote/external runtime imports, code splitting/dynamic chunks, emitted non-CSS runtime assets, unresolved local asset references, or relative module imports in a built HTML/CSS/JS artifact.
- Caveats: Vite adds ~30 MiB/13 packages over esbuild and builds slower; `server-script.js` conversion is performed by source-aware `jsn-aiux deploy`, not by the built `dist/` artifact alone. Vite dev server replaces the old SSE watcher/static server while preserving `/api/` proxy and server-data hydration through `jsn`.
