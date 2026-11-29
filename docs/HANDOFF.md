# Veylora — AI / developer handoff

**Repository:** https://github.com/Mzarmehi1390/Veylora  
**Owner:** Mzarmehi1390  
**Product goal:** a desktop IDE that feels more modern and polished than stock VS Code, while reusing Code - OSS (not rewriting the editor engine).

This document is the single entry point for another AI or developer taking over.

---

## 1. What this project is

| Layer | Role | Location |
| --- | --- | --- |
| **Runtime** | Real desktop IDE | `vendor/code-oss` (Git submodule → `microsoft/vscode`) |
| **Product identity** | Name, Open VSX, no MS Marketplace | `scripts/apply-branding.mjs` → patches `product.json` |
| **First-party features** | Dashboard, workspace, theme, diagnostics, scaffolds (Python/Node/TypeScript/Rust/Go/Java/C++/web), profile, tasks helpers (Node/Python/web/Rust/Go/TypeScript/Java/C++), multi-root helpers, optional AI points, multi-language snippets | `extensions/veylora-core/` |
| **Dev orchestration** | Bootstrap / watch / launch | `scripts/*.mjs` |
| **Legacy prototype** | Old PyQt6 editor — **reference only** | `veylora/`, `legacy/` |
| **Compat entry** | `python main.py` → same Code-OSS launcher | `main.py` |

**Do not** treat `veylora/` or `legacy/` as the app to ship. Supported launch path is Code - OSS + Veylora Core.

---

## 2. Current branch state

| Ref | Meaning |
| --- | --- |
| `main` | Last merged foundation (Code-OSS adoption, Core ~0.2, basic CI) |
| `develop/modern-foundation` | **Preferred work branch** — Core 0.4.15 (further modern profile defaults: eol, detectIndentation off, indentation guides, editor limit; Apply-to-All keybinding). Previous 0.4.14: dashboard HTML escaping fixed; modern profile further polished with unicode highlights + revealIfOpen + terminal cursor; dashboard Apply-to-All button. Scaffolds (incl. TypeScript/Rust/Go/Java/C++), modern profile (further refined with more privacy/performance defaults + dashboard status), light theme, walkthrough, multi-root helpers, optional AI integration points, tasks helpers (incl. Rust/Go/TypeScript/Java/C++) + richer health, dashboard project-kind display, improved product icon, restored dashboard/commands entrypoint, multi-language snippets, release workflow, contribution guide. **CI + Build (VSIX) expected green**. `compile-workbench-linux` now uses Ubuntu 26.04-compatible package names (`libasound2t64`, `libgdk-pixbuf-2.0-0`) with fallback. Merge PR form presented for owner. |

If `develop/modern-foundation` is not yet merged, continue from that branch (or merge it to `main` first).

Pinned upstream example (verify with `git submodule status`):  
`vendor/code-oss` → `microsoft/vscode` at a fixed commit (see `.gitmodules` + submodule SHA).

---

## 6. What is already done

- [x] Code - OSS submodule + launch unification
- [x] Branding + Open VSX
- [x] Veylora Core: dashboard webview, workspace init (`.veylora/workspace.json`), diagnostics
- [x] Core 0.3: health check, welcome command, keybinding, init hint, schema v2 modern defaults, richer theme
- [x] Core 0.4: project scaffolds for Python, Node, and static web (skip existing files, stamp `.veylora/workspace.json`)
- [x] Core 0.4.8: TypeScript project scaffold (strict tsconfig, ESM, node:test) + tasks detection prefers `tsconfig.json`
- [x] Core 0.4.9: Rust (Cargo) and Go (go.mod) project scaffolds + tasks helpers already covered them
- [x] Core 0.4.10: multi-language snippets (Python, TypeScript, JavaScript, Rust, Go, HTML) with Veylora prefixes
- [x] Core 0.4.11: Java (Maven) project scaffold + tasks detection for pom.xml / Gradle + Java snippets
- [x] Core 0.4.12: C++ (CMake) project scaffold + tasks detection for CMakeLists.txt + C++ snippets
- [x] Modern settings profile (telemetry off, quieter watcher/search, folder-scoped) + refinements (preview off, auto-save, update/extensions manual, more excludes)
- [x] Veylora Light theme + getting-started walkthrough
- [x] Multi-root workspace helpers (folder picker, apply profile to all, health/dashboard awareness)
- [x] Optional AI assistant integration points (provider-agnostic, user-controlled, off by default)
- [x] Improved product icon (modern gradient V mark for activity bar, walkthrough, and installer resources)
- [x] Dashboard panel reuse + live AI status + Getting Started button
- [x] Additional keybindings for new project, health check, configure tasks, and Apply Modern Profile
- [x] Restored complete `extension.ts` entrypoint (previously placeholder) wiring all commands, sidebar, status bar, CSP webviews
- [x] Tasks helpers: detect Node/Python/web/Rust/Go/TypeScript/Java/C++, suggest/generate minimal `.vscode/tasks.json`, Configure Tasks command, richer health signals (Core 0.4.6–0.4.12)
- [x] Dashboard shows detected project kind and modern profile status (telemetry off proxy); HTML escaping in webviews is correct
- [x] Integration CI
- [x] Build workflow that packages VSIX
- [x] Release workflow: tag `v*` publishes the VSIX plus `SHA256SUMS` on a GitHub Release
- [x] Docs: architecture, upstream, licensing, roadmap, contribution guide, this handoff
- [x] Core 0.4.12 source files restored after previous truncated commits; **CI + Build (VSIX) green**
- [x] `compile-workbench-linux` hardened for Ubuntu 26.04 package renames (libasound2t64 + libgdk-pixbuf-2.0-0) with fallback for older images
- [x] Core 0.4.13: enhanced modern profile (inline suggest, more excludes, terminal/scm tweaks, tips off) + dashboard profile status indicator + keybinding for Apply Modern Profile (version alignment fixed)
- [x] Core 0.4.14: fixed dashboard/sidebar HTML escaping (proper entity encoding); further profile polish (unicode highlight, revealIfOpen, terminal cursor blinking); dashboard Apply-to-All button; versions aligned
- [x] Core 0.4.15: further modern profile (files.eol, detectIndentation false, indentation guides, editor limit); Apply-to-All keybinding (Ctrl/Cmd+Shift+Alt+A)

---

## 7. Suggested next work (priority order)

1. **Owner merges** the presented PR from `develop/modern-foundation` → `main` (form shown; CI + VSIX green after alignment).
2. **Full Linux workbench compile** — re-trigger `compile-workbench-linux` via `workflow_dispatch` to validate the Ubuntu 26.04 deps fix against the pinned gulp/pnpm scripts.
3. **Open VSX publish** for `veylora-core` when ready.
4. **Installers** — signed or portable archives after the workbench compile is reliable.
5. Further recommended-extensions polish, additional scaffolds, or dashboard UX refinements if desired.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
