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
| `develop/modern-foundation` | **Preferred work branch** — Core **0.4.48** (Vue scaffold complete; CI contracts green). |
| `feat/core-0.4.49-svelte` | Ready feature branch: Svelte scaffold complete (Core 0.4.49). Create/merge PR into develop. |
| `feat/core-0.4.50-react` | In progress: React scaffold started (package/snippets/version bump). |

---

## 7. Suggested next work (priority order)

1. **Owner merges** the ready `feat/core-0.4.49-svelte` → `develop/modern-foundation` (CI should go green; contracts updated).
2. **Confirm CI green for 0.4.49** and prepare owner merge of `develop/modern-foundation` → `main`.
3. **Owner merges** a PR from `develop/modern-foundation` → `main` once CI + VSIX green (older open PRs #4–#6 are largely superseded).
4. **Full Linux workbench compile** — monitor the `compile-workbench-linux` run (Ubuntu 26.04 deps fix).
5. **Open VSX publish** for `veylora-core` when ready.
6. **Installers** — signed or portable archives after the workbench compile is reliable.
7. Complete React scaffold (0.4.50) or further scaffolds/dashboard UX/settings refinements.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
