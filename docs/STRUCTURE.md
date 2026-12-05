# Repository structure

```text
Veylora/
├── .github/
│   └── workflows/
│       ├── ci.yml          # Fast integration: tests, typecheck, Python compile
│       ├── build.yml       # VSIX package artifact; optional full Code-OSS compile
│       └── release.yml     # Tag v* → GitHub Release with VSIX + SHA256SUMS
├── docs/
│   ├── HANDOFF.md          # Start here for takeover
│   ├── AGENTS.md           # Rules for AI agents
│   ├── ARCHITECTURE.md     # Product/runtime layers
│   ├── ROADMAP.md          # Phased plan
│   ├── STRUCTURE.md        # This file
│   ├── UPSTREAM.md         # Submodule workflow
│   ├── CONTRIBUTING.md     # Contribution guide + recommended extensions notes
│   └── LICENSING.md
├── extensions/
│   └── veylora-core/       # First-party VS Code-compatible extension
│       ├── src/extension.ts
│       ├── src/scaffolds.ts  # Python, Node, TypeScript, Rust, Go, Java, C++, C#, PHP, Ruby, Kotlin, Swift, Dart, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, React, Angular, Solid, and static web starters
│       ├── src/profile.ts    # Folder-scoped modern settings profile
│       ├── src/tasks.ts      # Project-kind detection + tasks.json helpers (incl. Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, React, Angular, Solid)
│       ├── src/workspace.ts  # Multi-root folder selection helpers
│       ├── src/ai.ts         # Provider-agnostic AI configuration status
│       ├── themes/           # Veylora Dark + Veylora Light
│       ├── snippets/         # Python, TypeScript, JavaScript, Rust, Go, Java, C++, C#, PHP, HTML, Kotlin, Swift, Dart, Ruby, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Dockerfile, Terraform, YAML (Kubernetes, Ansible, Helm), Deno (TypeScript), Bun (TypeScript), Vue, Svelte, React, Angular, Solid
│       ├── resources/        # Improved product icon (veylora.svg)
│       ├── package.json
│       └── tsconfig.json
├── scripts/
│   ├── bootstrap.mjs       # Submodule + installs
│   ├── apply-branding.mjs  # product.json → Veylora + Open VSX
│   ├── watch.mjs           # Upstream watch
│   ├── launch.mjs          # Dev launch with extensionDevelopmentPath
│   └── launcher-paths.mjs
├── tests/                  # Node integration tests (manifest + scripts)
├── vendor/
│   └── code-oss/           # Git submodule (microsoft/vscode pin)
├── veylora/                # LEGACY PyQt package — not the shipped runtime
├── legacy/                 # LEGACY prototype scripts
├── main.py                 # Compat entry → Code-OSS launcher
├── package.json            # Root orchestration (v0.4.52 on develop branch)
├── pyproject.toml
├── requirements.txt
├── README.md
└── THIRD_PARTY_NOTICES.md
```

## Mental model

```text
[User launches Veylora]
        │
        ▼
scripts/launch.mjs ──► vendor/code-oss (Electron workbench)
        │                        │
        │                        ├── extensions host
        │                        └── Veylora Core (extensionDevelopmentPath or bundled later)
        ▼
product.json branding (name, Open VSX, ids)
```

Legacy Python UI is intentionally off the launch path.
