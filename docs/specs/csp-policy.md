# Content Security Policy (CSP) & Inline-Style Inventory (`#12`)

## 1. Active CSP Policy (`src/middleware/security-headers.js`)

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self' data:;
connect-src 'self';
frame-ancestors 'self';
object-src 'none';
base-uri 'self';
form-action 'self'
```

- **`script-src 'self'`** is strictly enforced — no `'unsafe-inline'`, no `'unsafe-eval'`, and no external script origins.
- **`object-src 'none'`**, **`frame-ancestors 'self'`**, **`base-uri 'self'`**, and **`form-action 'self'`** prevent clickjacking, plug-in execution, base-tag hijacking, and cross-origin form exfiltration.

---

## 2. Frontend Inline-Style Inventory (Audited 2026-12-07)

| Location | Inline `style=` Attributes | `<style>` Elements | Dynamic `.style.` Calls | Notes |
|---|---|---|---|---|
| `public/api-client.js` | 0 | 0 | **0** *(reduced from 9)* | Global error banner styles externalized into `public/styles.css`. |
| `public/index.html` | 288 | 0 | — | Legacy spacing/flex/grid utility inline styles across domain dialogs. |
| `public/settings.html` | 83 | 0 | — | Legacy card/form layout inline styles. |
| `public/systems.html` | 71 | 0 | — | Catalog & pipeline modal layout inline styles. |
| `public/tutorial-shell.html` | 13 | 1 | — | Split-pane shell layout & spotlight overlay styles. |
| `public/tutorials.html` / `new-system.html` | 18 | 0 | — | Card layout inline styles. |
| `public/a11y.js`, `tutorial-shell.js`, `theme.js`, `tutorial.js` | — | — | 29 | Runtime spotlight bounding-box coordinates (`top`/`left`/`width`/`height`) and accessibility overlay positioning. |

## 3. Residual Exception Rationale & Remediation Plan

- **Why `style-src 'self' 'unsafe-inline'` currently remains:** Removing `'unsafe-inline'` for styles today would break the 473 legacy `style="..."` layout attributes and runtime tutorial spotlight coordinate positioning in the zero-build static HTML frontend.
- **Guardrail:** New frontend code must use external CSS classes in `public/styles.css` rather than inline `style="..."` attributes or `.style.cssText` assignments (enforced as demonstrated in `public/api-client.js`). Once legacy HTML layout attributes are refactored into utility classes during the Phase 3 Operations UI redesign (`#4`), `style-src-elem 'self'` can be locked down without `'unsafe-inline'`.
