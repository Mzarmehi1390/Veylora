# Nova Code

A desktop code editor built on Monaco, with a real VS Code extension host.

## Quick start (فعالسازی سریع)

```bash
npm install
npm run dev          # development, hot reload
```

Installable build (Windows x64, one-click installer, no admin rights):

```bash
npm run dist
# → release/Nova-Code-<version>-setup.exe
```

The installer is per-user (`%LOCALAPPDATA%\Programs\Nova Code`), creates desktop
and start-menu shortcuts, and starts the app when it finishes. Nothing needs to
be installed on the target machine besides the setup file.

Packaging needs no Visual Studio / build tools: the only native dependency
(`node-pty`) ships N-API prebuilds that are used as-is.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the editor with hot reload |
| `npm run build` | Build app + vendored VS Code sources into `out/` |
| `npm run dist` | Build and produce the Windows installer |
| `npm run dist:fast` | Unpacked app in `release/win-unpacked` (no installer, fastest) |
| `npm run typecheck` | Typecheck main, preload and renderer |
| `npm run icon` | Regenerate `build/icon.png` / `build/icon.ico` |
| `npm run vendor:probe-exthost` | Boot the vendored VS Code extension host and run an extension |
| `npm run vendor:probe-runtime` | Same through Nova's own host runtime |
| `npm run vendor:sync -- <tag>` | Re-pin the vendored VS Code sources |

## Where things live

```
src/main        Electron main process: services (fs, git, lsp, debug, terminal, extensions…)
src/preload     Typed IPC bridge
src/renderer    React UI + Monaco + extension runtime
src/shared      Types shared by all three
vendor/vscode   VS Code sources copied from upstream (MIT) and built to vendor/vscode/build
scripts         Vendoring, vendor build, icon generation, probes
build           App icon (generated)
out             Build output (packaged)
release         Installer output
```

Nova follows one rule: **functionality VS Code already has is copied from VS
Code**, not re-implemented. `vendor/vscode/README.md` lists what is vendored and
why. Nova-only behaviour is written in `src/`.

## Extensions

- Install VS Code extensions from Open VSX or from a `.vsix` file.
- The real VS Code extension host can be enabled with
  `"extensions": { "experimentalNativeHost": true }` in `settings.json`; it is
  experimental because it currently runs alongside the built-in host.

## Troubleshooting

- Logs: `%APPDATA%\Nova Code\logs\main.log` (rotated at 2 MB). Startup timings
  (`[timing] window shown in … ms`, `renderer loaded in … ms`) are written there.
- A renderer crash reloads the window once instead of leaving a dead window.
- Window state (size, position, maximized) is restored from the last session.
- `nova .` / `nova <folder>` opens that folder; a second launch reuses the
  running window instead of starting a second copy.

## Performance notes

- The window is shown as soon as Chromium can paint it; the extension host,
  file index and everything else start afterwards, off the critical path.
- The renderer bundle is compiled once by V8 and reused through its code cache
  on later launches.
- Monaco language definitions are loaded per language, on demand, not up front.
- The installer carries one locale (`en-US`) and only the runtime part of
  `node-pty`; build inputs, sources and other platforms' binaries are pruned.

## License

MIT.
