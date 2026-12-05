# Veylora Roadmap

Phased plan for the product layer on Code - OSS. The editor engine is not rewritten.

## Phase 0 — Foundation (done)

- [x] Code - OSS submodule + single launch path (`scripts/launch.mjs` / `python main.py`)
- [x] Branding + Open VSX gallery configuration
- [x] Veylora Core extension skeleton (dashboard, workspace init, diagnostics)
- [x] Integration CI (tests + typecheck + legacy Python)
- [x] Build workflow that packages VSIX
- [x] Docs: architecture, upstream, licensing, structure, handoff

## Phase 1 — Product polish & merge readiness (mostly done)

- [x] Core 0.3: health check, welcome, keybinding, init hint, schema v2 modern defaults, richer theme
- [x] Core 0.4: project scaffolds (Python, Node, static web) — skip existing files, stamp `.veylora/workspace.json`
- [x] Modern settings profile (telemetry off, quieter watcher/search, folder-scoped)
- [x] Veylora Light theme + getting-started walkthrough
- [x] Multi-root workspace helpers
- [x] Optional provider-agnostic AI configuration points (off by default)
- [x] Improved product icon
- [x] Dashboard panel reuse + live AI status + Getting Started button (Core 0.4.4)
- [x] Additional keybindings (including Configure Tasks)
- [x] Release workflow: tag `v*` publishes VSIX + SHA256SUMS
- [ ] Owner merges the presented PR from `develop/modern-foundation` → `main` (form shown; CI + VSIX green)

## Phase 2 — Differentiation & reliability (in progress)

- [x] Harden `compile-workbench-linux` job — Ubuntu 26.04 package names + fallback for older images
- [x] Recommended extensions curation + contribution guide polish (`docs/CONTRIBUTING.md`)
- [x] Tasks helpers and richer workspace health signals (many languages through SolidJS)
- [x] Settings profile refinements (more privacy/performance defaults)
- [x] Core 0.4.13–0.4.51: successive scaffolds, profile polish, dashboard UX, HTML escaping, multi-language parity (see git history for detail)
- [x] Core 0.4.52: SolidJS project scaffold + tasks detection for src/App.tsx/package.json + Solid snippets + recommendation; dashboard badge synced to 0.4.52
- [ ] Open VSX publish for `veylora-core` when ready
- [ ] Installers — signed or portable archives after workbench compile is reliable

## Non-goals

- Rewriting the editor from scratch
- Shipping Microsoft Marketplace endpoints or MS branding
- Forcing any specific AI vendor
- Promoting the legacy PyQt prototype (`veylora/`, `legacy/`) as the primary app

## Notes

Preferred work branch: `develop/modern-foundation`. Full Code - OSS Electron rebuild stays on `workflow_dispatch` or release tags. Current product version: **0.4.52** (SolidJS scaffold complete). Compile job targets Ubuntu 26.04 package layout. Dashboard badge and diagnostics version are in sync.
