# Veylora — AI / developer handoff

**Repository:** https://github.com/Mzarmehi1390/Veylora  
**Owner:** Mzarmehi1390  
**Product goal:** a desktop IDE that feels more modern and polished than stock VS Code, while reusing Code - OSS (not rewriting the editor engine).

This document is the single entry point for another AI or developer taking over.

---

## 2. Current branch state

| Ref | Meaning |
| --- | --- |
| `main` | Last merged foundation (Code-OSS adoption, Core ~0.2, basic CI) |
| `develop/modern-foundation` | **Preferred work branch** — Core **0.4.22** (Zig scaffold + tasks + Ruby/Zig snippets). Integration CI green on recent pushes. |

---

## 7. Suggested next work (priority order)

1. Confirm CI + VSIX green on `develop/modern-foundation` after Core 0.4.22 (dashboard badge may still show 0.4.21 until extension.ts version string is bumped in a follow-up).
2. **Owner merges** a PR from `develop/modern-foundation` → `main` once CI + VSIX green (older open PRs #4–#6 are largely superseded).
3. **Full Linux workbench compile** — re-trigger `compile-workbench-linux` via `workflow_dispatch` to validate the Ubuntu 26.04 deps fix.
4. **Open VSX publish** for `veylora-core` when ready.
5. **Installers** — signed or portable archives after the workbench compile is reliable.
6. Optional: sync dashboard badge / diagnostics version string to 0.4.22; further scaffolds or dashboard UX if desired.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
