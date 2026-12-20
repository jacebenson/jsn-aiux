# jsn-aiux

Standalone AIUX / Web Components companion CLI for `jsn`.

Build your Web Component / AIUX project once, then deploy it to whichever target your ServiceNow instance supports:

- `--target uipage` *(default)* — self-contained `sys_ui_page` (`direct=true`), works on every PDI today.
- `--target spwidget` — wraps the bundle in an `sp_widget`.
- `--target aiux` — checks for `sys_aix_experience` (Zurich P12+ / Australia P5+) and guides native `now-sdk` deployment.

## Usage

```bash
# Preview locally with live reload (http://localhost:3000)
jsn-aiux dev ./my-app --port 3000

# Preview the deployment plan
jsn-aiux deploy ./my-app --target uipage --dry-run

# Deploy to your active jsn instance (inherits jsn auth & guards)
jsn-aiux deploy ./my-app --target uipage
jsn-aiux deploy ./my-app --target spwidget
```
