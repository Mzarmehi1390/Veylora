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
| `develop/modern-foundation` | **Preferred work branch** — Core **0.4.29** (Crystal scaffold + tasks + snippets + recommendation; dashboard badge synced; HTML escaping fixed). Placeholder files from the initial Nim commits have been restored; Integration CI should now be green. |

---

## 7. Suggested next work (priority order)

1. **Owner merges** a PR from `develop/modern-foundation` → `main` once CI + VSIX green (older open PRs #4–#6 are largely superseded).
2. **Full Linux workbench compile** — re-trigger `compile-workbench-linux` via `workflow_dispatch` to validate the Ubuntu 26.04 deps fix.
3. **Open VSX publish** for `veylora-core` when ready.
4. **Installers** — signed or portable archives after the workbench compile is reliable.
5. Further scaffolds, dashboard UX, or settings refinements as desired.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
