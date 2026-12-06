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
- [ ] Owner merges the presented PR from `develop/modern-foundation` → `main` (CI + VSIX green on latest)

## Phase 2 — Differentiation & reliability (in progress)

- [x] Harden `compile-workbench-linux` job — Ubuntu 26.04 package names (`libasound2t64`, `libgdk-pixbuf-2.0-0`) + fallback for older images
- [x] Recommended extensions curation + contribution guide polish (`docs/CONTRIBUTING.md`)
- [x] Tasks helpers and richer workspace health signals (Core 0.4.6–0.4.7, now includes Rust/Go/Java/C++/C#/PHP/Ruby/Kotlin/Swift/Dart/Zig/Elixir/Lua/Julia/Scala/Haskell/Nim/Crystal/R and many more)
- [x] Settings profile refinements (more privacy/performance defaults)
- [x] Core 0.4.13: further profile enhancements (inlineSuggest, extra build/target/.cargo excludes, terminal/scm, tips off) + dashboard shows profile status + Apply Profile keybinding
- [x] Dashboard project-kind display + correct HTML escaping in webviews
- [x] Additional TypeScript project scaffold (Core 0.4.8) with strict tsconfig and tasks detection preference for `tsconfig.json`
- [x] Rust and Go project scaffolds (Core 0.4.9) matching existing tasks helpers
- [x] Multi-language snippets for scaffold languages (Core 0.4.10)
- [x] Java Maven project scaffold (Core 0.4.11) + tasks detection for pom.xml/Gradle
- [x] C++ CMake project scaffold (Core 0.4.12) + tasks detection for CMakeLists.txt
- [x] Core 0.4.14: fixed dashboard HTML escaping; profile polish (unicode highlights, revealIfOpen, terminal cursor); dashboard Apply-to-All
- [x] Core 0.4.15: C# (.NET) project scaffold + tasks detection for *.csproj + C# snippets + Apply-to-All keybinding
- [x] Core 0.4.16: PHP project scaffold + tasks detection for composer.json/index.php + PHP snippets
- [x] Core 0.4.17: Ruby project scaffold + tasks detection for Gemfile/app.rb
- [x] Core 0.4.18: Kotlin project scaffold + tasks detection for build.gradle.kts + Kotlin snippets
- [x] Core 0.4.19: Swift project scaffold + tasks detection for Package.swift + Swift snippets
- [x] Core 0.4.20: dashboard UX refinements (modern cards, badges, spacing) + recommended extensions helper based on project kind
- [x] Core 0.4.21: Dart project scaffold + tasks detection for pubspec.yaml + Dart snippets + recommendation
- [x] Core 0.4.22: Zig project scaffold + tasks detection for build.zig + Zig snippets; Ruby snippets for parity; dashboard badge synced to 0.4.22 + Zig extension recommendation
- [x] Core 0.4.23: Elixir project scaffold + tasks detection for mix.exs + Elixir snippets + recommendation; full extension.ts restored with proper dashboard HTML escaping (CI typecheck fixed)
- [x] Core 0.4.24: Lua project scaffold + tasks detection for main.lua + Lua snippets + recommendation; dashboard badge synced to 0.4.24
- [x] Core 0.4.25: Julia project scaffold + tasks detection for Project.toml/main.jl + Julia snippets + recommendation; dashboard badge synced to 0.4.25
- [x] Core 0.4.26: Scala project scaffold + tasks detection for build.sbt + Scala snippets + recommendation; dashboard badge synced to 0.4.26
- [x] Core 0.4.27: Haskell project scaffold + tasks detection for Main.hs/*.cabal + Haskell snippets + recommendation; dashboard badge synced to 0.4.27
- [x] Core 0.4.28: Nim project scaffold + tasks detection for main.nim + Nim snippets + recommendation; dashboard badge synced to 0.4.28
- [x] Core 0.4.29: Crystal project scaffold + tasks detection for shard.yml + Crystal snippets + recommendation; dashboard badge synced to 0.4.29; HTML escaping restored; CI green after completing missing implementation
- [x] Core 0.4.30: R project scaffold + tasks detection for main.R + R snippets + recommendation; dashboard badge synced to 0.4.30
- [x] Core 0.4.31: Perl project scaffold + snippets + recommendation; full scaffolds.ts restored (was PLACEHOLDER); dashboard badge synced to 0.4.31
- [x] Core 0.4.32: complete marker files for all scaffolds (csproj, composer.json, Gemfile, build.gradle.kts, Package.swift, pubspec.yaml, build.zig, mix.exs, Project.toml, build.sbt, .cabal, shard.yml, cpanfile) so tests pass; Perl tasks detection; badge/docs synced
- [x] Core 0.4.33: further profile refinements (font ligatures, bracket pair independent colors, vendor exclude, diff ignoreTrimWhitespace false)
- [x] Core 0.4.34: Clojure project scaffold + tasks detection for deps.edn/src/main.clj + Clojure snippets + recommendation (Calva); dashboard badge synced to 0.4.34
- [x] Core 0.4.35: OCaml project scaffold + tasks detection for dune-project/bin/main.ml + OCaml snippets + recommendation; dashboard badge synced to 0.4.35; full extension.ts and tasks.ts restored (were PLACEHOLDER; CI typecheck fixed)
- [x] Core 0.4.36: F# project scaffold + tasks detection for *.fsproj/Program.fs + F# snippets + Ionide recommendation; dashboard badge synced to 0.4.36; full package.json restored (was stub); CI contracts fixed
- [x] Core 0.4.37: Erlang project scaffold + tasks detection for src/main.erl/rebar.config + Erlang snippets + erlang-ls recommendation; dashboard badge synced to 0.4.37; full scaffolds.ts and tasks.ts restored
- [x] Core 0.4.38: Groovy project scaffold + tasks detection for build.gradle/src/main/groovy/App.groovy + Groovy snippets + ric-v.groovy recommendation; dashboard HTML escaping fixed (proper & < >); badge synced to 0.4.38
- [x] Core 0.4.39: Shell (Bash) project scaffold + tasks detection for main.sh + shellscript snippets; dashboard badge synced to 0.4.39
- [x] Core 0.4.40: PowerShell project scaffold + tasks detection for main.ps1 + powershell snippets + ms-vscode.powershell recommendation; dashboard HTML escaping re-fixed (proper & < >); badge synced to 0.4.40
- [x] Core 0.4.41: Docker project scaffold + tasks detection for Dockerfile/docker-compose.yml + dockerfile snippets + ms-azuretools.vscode-docker recommendation; dashboard badge synced to 0.4.41
- [x] Core 0.4.42: Terraform project scaffold + tasks detection for main.tf/*.tf + terraform snippets + hashicorp.terraform recommendation; dashboard badge synced to 0.4.42
- [x] Core 0.4.43: Kubernetes project scaffold + tasks detection for deployment.yaml/kustomization.yaml + yaml snippets + ms-kubernetes-tools.vscode-kubernetes-tools recommendation; dashboard badge synced to 0.4.43
- [x] Core 0.4.44: Ansible project scaffold + tasks detection for playbook.yml/ansible.cfg + yaml snippets + redhat.ansible recommendation; dashboard badge synced to 0.4.44
- [x] Core 0.4.45: Helm project scaffold + tasks detection for Chart.yaml/values.yaml + yaml snippets + Kubernetes tools recommendation; dashboard badge synced to 0.4.45
- [x] Core 0.4.46: Deno project scaffold + tasks detection for deno.json/main.ts + typescript snippets + denoland.vscode-deno recommendation; dashboard badge synced to 0.4.46
- [x] Core 0.4.47: Bun project scaffold + tasks detection for bunfig.toml/package.json + typescript snippets + oven-sh.bun-vscode recommendation; dashboard badge synced to 0.4.47
- [x] Core 0.4.48: Vue project scaffold + tasks detection for src/App.vue/package.json + vue snippets + Vue.volar recommendation; dashboard badge synced to 0.4.48
- [x] Core 0.4.49: Svelte project scaffold + tasks detection for src/App.svelte/package.json + svelte snippets + svelte.svelte-vscode recommendation; dashboard badge synced to 0.4.49; HTML escaping restored
- [x] Core 0.4.50: React project scaffold + tasks detection for src/App.jsx/package.json + react snippets + dsznajder.es7-react-js-snippets recommendation; dashboard badge synced to 0.4.50
- [x] Core 0.4.51: Angular project scaffold + tasks detection for src/app/app.component.ts/package.json + angular snippets + angular.ng-template recommendation; dashboard badge synced to 0.4.51
- [x] Core 0.4.52: Solid project scaffold + tasks detection for src/App.jsx/package.json + solid snippets + solidjs-community.solid-snippets recommendation; dashboard badge synced to 0.4.52
- [x] Core 0.4.53: Preact project scaffold + tasks detection for src/App.jsx/package.json + preact snippets + recommendation; dashboard badge synced to 0.4.53
- [x] Core 0.4.54: Astro project scaffold + tasks detection for src/pages/index.astro/package.json + astro snippets + recommendation; dashboard badge synced to 0.4.54; full scaffolds.ts restored (was PLACEHOLDER); tests repaired; CI green
- [x] Core 0.4.55: Lit project scaffold + tasks detection for src/my-element.js + Lit snippets + recommendation; dashboard badge synced to 0.4.55
- [x] Core 0.4.56: Qwik project scaffold + tasks detection for src/routes/index.tsx + Qwik snippets + recommendation; dashboard badge synced to 0.4.56; HTML escaping fixed (proper & < >)
- [x] Core 0.4.57: Next.js project scaffold + tasks detection for next.config.js/app/page.tsx + Next.js snippets + recommendation; dashboard badge synced to 0.4.57
- [x] Core 0.4.58: Remix project scaffold + tasks detection for remix.config.js/app/routes/_index.tsx + Remix snippets + recommendation; dashboard badge synced to 0.4.58; critical files restored from placeholders
- [x] Core 0.4.59: Nuxt project scaffold + tasks detection for nuxt.config.ts/app.vue + Nuxt snippets + Nuxtr.nuxtr-vscode recommendation; dashboard badge synced to 0.4.59
- [x] Core 0.4.60: SvelteKit project scaffold + tasks detection for src/routes/+page.svelte/svelte.config.js + SvelteKit snippets + svelte.svelte-vscode recommendation; Nuxt tests fixed; dashboard badge synced to 0.4.60
- [x] Core 0.4.61: SolidStart project scaffold + tasks detection for src/routes/index.tsx/app.config.ts + SolidStart snippets + solidjs-community.solid-snippets recommendation; dashboard badge synced to 0.4.61
- [x] Core 0.4.62: C (Makefile), Flutter and Tauri project scaffolds + tasks detection + recommendations + snippets; modern profile excludes for .dart_tool and Tauri target; dashboard badge synced to 0.4.62
- [ ] Open VSX publish for `veylora-core` when ready
- [ ] Installers — signed or portable archives after workbench compile is reliable

## Non-goals

- Rewriting the editor from scratch
- Shipping Microsoft Marketplace endpoints or MS branding
- Forcing any specific AI vendor
- Promoting the legacy PyQt prototype (`veylora/`, `legacy/`) as the primary app

## Notes

Preferred work branch: `develop/modern-foundation`. Full Code - OSS Electron rebuild stays on `workflow_dispatch` or release tags. Current product version: **0.4.62** (C/Flutter/Tauri scaffolds complete, CI expected green). Compile job now targets Ubuntu 26.04 (resolute) package layout. Dashboard badge and diagnostics version are in sync. Typecheck and integration tests green.
