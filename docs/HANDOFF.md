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
| `develop/modern-foundation` | **Preferred work branch** — Core 0.4.16 in progress (PHP scaffold started; scaffolds tests fixed for C# so CI can go green). Previous 0.4.15 C# scaffold. CI was red due to missing csharp in scaffolds.test.mjs; fixed. |

---

## 7. Suggested next work (priority order)

1. Complete the PHP scaffold source (scaffolds.ts) and tasks.ts push so Core 0.4.16 is full.
2. **Owner merges** the presented PR from `develop/modern-foundation` → `main` once CI + VSIX green.
3. **Full Linux workbench compile** — re-trigger `compile-workbench-linux` via `workflow_dispatch` to validate the Ubuntu 26.04 deps fix.
4. **Open VSX publish** for `veylora-core` when ready.
5. **Installers** — signed or portable archives after the workbench compile is reliable.
6. Further recommended-extensions polish, additional scaffolds, or dashboard UX refinements if desired.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
