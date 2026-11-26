# plannotator-compat — omp overrides for the official Plannotator extension

This package carries **no Plannotator code**. It is a ~10 KB compatibility
layer (three shims, three launcher files) that lets the officially installed
`@plannotator/pi-extension` run on an omp fork and shows omp in its Ask-AI
picker.

## Why it exists

The official package imports `@earendil-works/pi-coding-agent`,
`@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` (upstream Pi's
npm scope). An omp fork provides the same packages under `@oh-my-pi/*`. The
three `shims/` packages re-export the fork's sources under the
`@earendil-works/*` names, and the `overrides` block in `package.json`
redirects every resolution to them.

There is no `pi-tui` shim: Plannotator 0.29.5 stopped importing
`@earendil-works/pi-tui` (its one shortcut now uses the literal key id
`"ctrl+alt+p"`), and omp 19.2 refuses to load an extension that imports a
pi-tui package, so the shim could not be used even if it existed.

The `pi-ai` shim additionally re-exports `Type` from
`@oh-my-pi/omptype/src/typebox.ts`, because Plannotator uses
typebox-style builders (`Type.Number(...)`, `Type.String(...)`) that the
fork's `ai` package only re-exports as a type.

## Layout

```
plannotator-compat/
├── package.json          # overrides: @earendil-works/* -> file:./shims/*
├── README.md
├── launchers/
│   ├── pi.cmd            # `pi` -> omp.exe + catalog overlay (Windows)
│   ├── pi                # same, for git-bash
│   └── pi-catalog.yml    # enabledModels overlay keeping RPC reply under 1 MiB
└── shims/
    ├── pi-coding-agent/  # main -> fork coding-agent src/index.ts
    ├── pi-ai/            # index.js re-exports fork ai + typebox Type
    └── pi-agent-core/    # main -> fork agent src/index.ts
```

## Offer omp as Plannotator's "Pi" agent

Ask AI in Plannotator lists agents by **binary name**: `claude`, `codex`,
`opencode`, `pi`, `qwen`. There is no `omp` provider, and `piExecutablePath`
is not reachable from `plannotator.json`, so an omp-only machine shows no Pi
entry.

Two facts make a shim sufficient:

1. omp speaks the same RPC dialect: `omp --version` prints a parseable
   version and `omp --mode rpc` answers
   `{"type":"ready","protocolVersion":1,...}`, followed by
   `get_available_models`.
2. omp caps one RPC frame at 1 MiB (`MAX_RPC_FRAME_BYTES`), and the
   unfiltered catalog serializes past that, so the reply degrades to
   `RPC response exceeded the transport limit` and Plannotator shows an
   empty provider. `enabledModels` in a config overlay narrows the
   advertised list and keeps the reply under the cap — no source change
   needed. `session.getAvailableModels()` applies that filter
   (`session/model-controls.ts`).

Install:

1. Copy `launchers/pi.cmd` and `launchers/pi` next to `omp.exe` on `PATH`.
2. Copy `launchers/pi-catalog.yml` to `~/.omp/agent/pi-catalog.yml`
   (or set `OMP_PI_CATALOG`).
3. Edit `enabledModels` to the models you want in the picker. Keep it short:
   the list is serialized in full.
4. Restart the Plannotator session. Ask AI then offers **Pi** with those
   models, answered by omp.

The shim is a plain launcher: `omp` invoked normally is unaffected.

## Install / update flow

1. Install the official extension normally:
   `omp plugin install @plannotator/pi-extension`
2. Apply the overrides in the plugins root
   (`~/.omp/plugins/package.json`) so bun resolves
   `@earendil-works/*` through this package's shims:
   ```json
   {
     "dependencies": {
       "@plannotator/pi-extension": "^0.29.1"
     },
     "overrides": {
       "@earendil-works/pi-coding-agent": "file:./shims/pi-coding-agent",
       "@earendil-works/pi-ai": "file:./shims/pi-ai",
       "@earendil-works/pi-agent-core": "file:./shims/pi-agent-core"
     }
   }
   ```
3. Copy `shims/` to `~/.omp/plugins/shims`. Rewrite the three
   `main`/`types` paths and the two import specifiers in `pi-ai/index.js` to
   **absolute** fork paths, because a relative path cannot cross drives:
   `D:/.ai/OMP/src/.oh-my-pi/packages/{agent,ai,tui,coding-agent}/src/index.ts`
   and `.../omptype/src/typebox.ts`.
4. Copy `pi-ai` and `pi-agent-core` from `~/.omp/plugins/shims/`
   into
   `~/.omp/plugins/node_modules/@plannotator/pi-extension/node_modules/@earendil-works/`.
   bun installs the peer dependency (`pi-coding-agent`) but not these three.
5. Check: `omp plugin list` shows `@plannotator/pi-extension`, and a fresh
   session loads without module-resolution errors.

## Upgrading Plannotator

Plannotator upgrades stay official:
`omp plugin install @plannotator/pi-extension@new`
The overrides persist in the plugins root and keep resolving the new
version through the same shims. Re-apply only if the extension's imports
change (check `grep -rhoE "@earendil-works/[a-z-]+" <installed>/`).

## Notes

- The shims in this directory use **relative** paths
  (`../../../../.oh-my-pi/packages/...`), which assume
  `omp-extensions-public/` sits beside the fork checkout. If the fork
  moves, update the three `main`/`types` paths.
- The installed copy at `~/.omp/plugins/shims/` uses **absolute** paths
  instead, because it lives on another drive where a relative path cannot
  reach the fork:
  `D:/.ai/OMP/src/.oh-my-pi/packages/*/src/index.ts`.
- `bun install` inside `~/.omp/plugins` preserves the overrides
  (they live in the root manifest, not in the installed package).
- bun materialises the **peer** dependency only (`pi-coding-agent`). The
  other two (`pi-ai`, `pi-agent-core`) are declared as
  devDependencies, so copy them into the extension's nested lookup
  directory:
  `~/.omp/plugins/node_modules/@plannotator/pi-extension/node_modules/@earendil-works/`.
  Directory symlinks are not enough: creating them on Windows needs
  elevation (WinError 1314); copy instead.