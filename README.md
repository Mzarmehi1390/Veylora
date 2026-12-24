# Veylora

Veylora is a fast, local-first desktop code editor built on Monaco with a Tauri 2
shell and a Rust main process, plus a real VS Code extension host. It reuses VS
Code's own MIT-licensed sources for functionality that VS Code already has.

## Features

- **Editing**: Monaco editor, syntax highlighting and TextMate grammars,
  breadcrumbs, minimap, multi-cursor, code folding, find/replace, merge-conflict
  resolution and local file history.
- **Navigation**: quick open, command palette, go to symbol and line, workspace
  search, outline and breadcrumbs.
- **Source control**: status, staging, diffs, commit, branches, fetch, pull,
  push, stash and commit history through Git.
- **Terminal**: integrated terminal with multiple profiles and shells.
- **Debugging**: launch configurations, breakpoints (line, conditional,
  function, hit count), call stack, scopes, variables and evaluate through the
  Debug Adapter Protocol.
- **Language support**: built-in language server management with diagnostics,
  completion, hover, go to definition, references, rename and code actions.
- **Extensions**: install from Open VSX or a `.vsix` file, and enable the
  vendored VS Code extension host for full compatibility.
- **AI assistant**: connect a local Ollama model or any OpenAI-compatible
  endpoint for explain, refactor and test generation.
- **Tasks, tests and settings**: task runner, test explorer, user and workspace
  settings, keybindings, snippets and four built-in themes.

## Quick start

```bash
npm install
npm run dev          # development, hot reload (needs the Rust toolchain)
```

Installable build (Windows x64, one-click installer, no admin rights):

```bash
npm run dist
# → src-tauri/target/release/bundle/nsis/Veylora_<version>_x64-setup.exe
```

The installer is per-user, creates desktop and start-menu shortcuts, and starts
the app when it finishes. The shell is Tauri 2 and renders the editor in the
system WebView (WebView2 on Windows); no Chromium or Node runtime is bundled.

Packaging needs the Rust toolchain and Node.js; the renderer bundle is built by
Vite before Cargo compiles the app.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the editor with hot reload (`tauri dev`) |
| `npm run build` | Build the app without an installer (`tauri build --no-bundle`) |
| `npm run dist` | Build the Windows NSIS installer from the Tauri bundle |
| `npm run typecheck` | Typecheck the renderer and shared code |
| `npm run icon` | Regenerate `build/icon.*` and `src-tauri/icons/*` |
| `npm run tauri -- <args>` | Run the Tauri CLI directly |
| `npm run vendor:probe-exthost` | Boot the vendored VS Code extension host and run an extension |
| `npm run vendor:probe-runtime` | Same through Veylora's own host runtime |
| `npm run vendor:sync -- <tag>` | Re-pin the vendored VS Code sources |

## Architecture

```
src-tauri       Rust core (Tauri 2): window, dialogs, settings, workspace and file access
src/renderer    React UI + Monaco; lib/veylora-api.ts is the typed bridge to the Rust core
src/shared      Types shared between the bridge and the UI
src/main        Legacy Electron main process (services are ported to src-tauri step by step)
vendor/vscode   VS Code sources copied from upstream (MIT) and built to vendor/vscode/build
scripts         Vendoring, vendor build, icon generation, probes
build           App icon (generated)
out             Build output (renderer bundle)
```

Each Rust capability lives in `src-tauri/src` and is exposed to the UI as a
Tauri command or event; the renderer bridge in `src/renderer/src/lib/veylora-api.ts`
keeps the same typed `VeyloraApi` (`src/shared/api.ts`) the UI already uses. The
renderer is split by feature into stores (`stores/`), libraries (`lib/`), editor
setup (`monaco/`) and view components (`components/`).

Veylora follows one rule: **functionality VS Code already has is copied from VS
Code**, not re-implemented. `vendor/vscode/README.md` lists what is vendored and
why. Veylora-only behaviour is written in `src/`.

## Extensions

- Install VS Code extensions from Open VSX or from a `.vsix` file.
- The real VS Code extension host can be enabled with
  `"extensions": { "experimentalNativeHost": true }` in `settings.json`; it is
  experimental because it currently runs alongside the built-in host.

## Troubleshooting

- `veylora .` / `veylora <folder>` opens that folder; a second launch focuses the
  running window instead of starting a second copy.
- Window state (size, position, maximized) is restored from the last session
  (`%APPDATA%\Veylora\window-state.json`, next to `settings.json` and
  `workspace-state.json`).

## Performance notes

- The shell is Tauri 2 with the system WebView: no Chromium and no Node runtime
  are bundled, so startup and idle memory stay far below an Electron app.
- The window is shown as soon as the page finishes loading; settings, workspace
  state and the window restore are read before the window is created.
- Monaco language definitions are loaded per language, on demand, not up front.

## License

MIT.
