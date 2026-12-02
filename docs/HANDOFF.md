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
| `develop/modern-foundation` | **Preferred work branch** — Core **0.4.35** base (OCaml complete, CI was green). Partial 0.4.36 F# scaffold attempted; scaffolds.ts currently has placeholder comment and needs full restore + F# completion. |

---

## 7. Suggested next work (priority order)

1. **Restore and complete F# scaffold (0.4.36)** — replace placeholder in scaffolds.ts, finish tasks.ts F# markers, add snippet, bump versions, update tests/docs, confirm CI green.
2. **Owner merges** a PR from `develop/modern-foundation` → `main` once CI + VSIX green (older open PRs #4–#6 are largely superseded).
3. **Full Linux workbench compile** — monitor the `compile-workbench-linux` run (Ubuntu 26.04 deps fix).
4. **Open VSX publish** for `veylora-core` when ready.
5. **Installers** — signed or portable archives after the workbench compile is reliable.
6. Further scaffolds, dashboard UX, or settings refinements as desired.

Non-goals: rewriting the editor from scratch; shipping MS branding/Marketplace; forcing any specific AI vendor.
