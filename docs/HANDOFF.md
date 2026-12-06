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
| `develop/modern-foundation` | **Preferred work branch** — Core **0.4.61** (SolidStart scaffold complete; full `scaffolds.ts` restored after PLACEHOLDER overwrite that broke typecheck/tests; extension package.json synced to 0.4.61 with SolidStart in walkthrough + snippets; CI + Build expected green after syntax fixes). |

---

## 7. Suggested next work (priority order)

1. **Owner merges** a PR from `develop/modern-foundation` → `main` (once CI + VSIX confirm green on latest).
2. **Full Linux workbench compile** — trigger/monitor the `compile-workbench-linux` job (Ubuntu 26.04 deps already fixed).
3. **Open VSX publish** for `veylora-core` when ready (requires owner credentials/decision).
4. **Installers** — signed or portable archives after the workbench compile is reliable.
5. Further scaffolds or dashboard UX/settings refinements / profile polish.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
