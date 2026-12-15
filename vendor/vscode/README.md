# Vendored VS Code sources

Nova does not re-implement functionality that VS Code already ships under MIT.
Anything VS Code already solved is copied from upstream into this folder, built
into `build/`, and imported as a normal module (`import { ... } from 'vs/...'`).
Only behaviour that does not exist in VS Code (Nova-specific features) is
written by hand in `src/`.

## Why a separate folder + build

- Upstream code is compiled with upstream settings (`strict`, `ES2024`,
  decorators, `nodenext` semantics). Nova's `tsconfig` is different.
- Compiling to `build/` produces `.js` + `.d.ts`, so the app consumes typed
  declarations and `skipLibCheck` applies instead of typechecking hundreds of
  upstream files on every run.
- `build/package.json` declares `"type": "module"` so Node/Electron can import
  the output directly.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run vendor:sync` | Download the whitelisted files from the pinned tag |
| `npm run vendor:build` | Compile `src/` to `build/` |
| `npm run vendor:probe-exthost` | Boot the real extension host and run a real extension |
| `npm run vendor:probe-runtime` | Same, but through Nova's own `ExtHostRuntime` (the code that ships) |
| `npm run vendor:sync -- 1.151.0` | Re-pin to another VS Code tag |

`typecheck` and `build` run `vendor:build` automatically via npm `pre*` hooks.

## Pinned version

See `VENDOR.json` (`tag`, `commit`, file count). Upstream is pinned on purpose:
an accidental upstream refactor must surface as a build error, not as silent
behaviour drift.

## Current stage

Stage 3 — the real extension host. 1,545 files, 16.9 MB:

| Adopted in Nova | VS Code module |
| --- | --- |
| Quick Open / command palette / symbol / file search ranking | `vs/base/common/fuzzyScorer` |
| `launch.json`, `tasks.json`, `.code-snippets`, extension grammars/themes/configuration parsing | `vs/base/common/json` |
| The `vscode` extension API, extension activation, module interception, storage, telemetry | `vs/workbench/api/common` (`extHost.*`) |
| Node half of the host: file system, search (ripgrep), terminal, task, debug, storage paths, `extensionHostProcess` | `vs/workbench/api/node` |
| Extension host ↔ workbench wire protocol | `vs/workbench/services/extensions/common` (`rpcProtocol`, `extensionHostProtocol`, `proxyIdentifier`) |

Proof: `npm run vendor:probe-exthost` boots the upstream extension host over an
in-memory RPC channel, activates a real CommonJS extension from disk, and calls
its command. No part of the API surface is Nova-authored.

`npm run vendor:probe-runtime` does the same through the code Nova actually
ships (`src/main/services/exthost/`): the runtime boots the host, opens a
document through a workbench hook, shows a notification, executes a command and
persists extension state. That runtime is started in the app by
`ExtensionsService` when `extensions.experimentalNativeHost` is enabled in
settings.

The native binaries the Node host links against (`@vscode/spdlog`,
`@vscode/native-watchdog`, `@vscode/windows-process-tree`, `@vscode/ripgrep-universal`,
`kerberos`, plus VS Code's `@vscode/proxy-agent`) are installed with
`--ignore-scripts` — they are only needed for *typing* right now. Their prebuilt
binaries must be allowed before the host runs in its own process.

## Next stages (in dependency order)

1. Wiring: replace Nova's hand-written `vscode` API shim in
   `src/main/services/extension-host.ts` with the real host, backed by
   main-thread handlers implemented on top of Nova's existing services, and run
   it in its own process via `extensionHostProcess` (enabling the native
   binaries above).
2. `vs/editor/common` — language feature types (`CompletionItem`,
   `DocumentSelector`, semantic tokens, inlay hints). The *behaviour* of these
   already ships inside the `monaco-editor` package (`vs/editor/contrib`:
   find, suggest, hover, code action, codelens, inlay hints, sticky scroll,
   semantic tokens, peek view, inline completions, links, folding, ...), so
   those features need provider wiring, not new code.
3. VS Code's built-in `extensions/` (git, typescript-language-features, json,
   css, html, markdown, emmet, npm, ...) as ordinary installed extensions.
4. Selective `vs/workbench/services/*/common` services (search, files,
   configuration, tasks, terminal, ...).

## License

MIT. Upstream license is copied to `LICENSE.txt`; every file keeps its original
Microsoft copyright header.
