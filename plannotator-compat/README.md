# plannotator-compat — omp helpers for the official Plannotator extension

This package carries **no Plannotator code**. It holds the launcher files
that surface omp in Plannotator's Ask-AI picker.

## Import compatibility: handled by the fork (shims retired)

The official `@plannotator/pi-extension` imports
`@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, and
`@earendil-works/pi-agent-core` (upstream Pi's npm scope). Earlier versions
of this package shipped three shims plus bun `overrides` to map those names
onto the omp fork's `@oh-my-pi/*` packages. **Those shims are retired.**

The omp fork's legacy-Pi compat layer remaps the specifiers at load time
(`packages/coding-agent/src/extensibility/plugins/legacy-pi-compat.ts`, wired
into the extension and plugin loaders). Its `legacy-pi-ai-shim.ts` also
supplies the runtime TypeBox `Type` builder (`Type.Object({ ... })`,
`Type.String(...)`) the extension uses, which the fork's `ai` package only
re-exports as a type.

Verified live: `@plannotator/pi-extension` 0.29.22 loads in a fresh omp
process with no `overrides` and no shim copies (`omp plugin doctor`: 4 ok,
0 warnings, 0 errors; Plannotator status/widget appear on the RPC stream).

Notes:

- The fork hard-refuses extensions that import a pi-tui package
  (`PiTuiImportError`). Plannotator 0.29.22 imports no pi-tui package. If a
  future Plannotator reintroduces one, it will not load on the fork — check
  before upgrading: search the installed package for `@earendil-works/`
  imports.
- On a stock (non-fork) omp the remapping disappears; the extension then
  needs its real `@earendil-works/*` peers installed.

## Install / update flow

1. Install the official extension normally:
   `omp plugin install @plannotator/pi-extension`
   (pin a version to reproduce: `@plannotator/pi-extension@0.29.22`)
2. No `overrides`, no shim copies. Confirm: `omp plugin list`,
   `omp plugin doctor`, and a fresh session loading without
   module-resolution errors.

## Upgrading Plannotator

Plannotator upgrades stay official:
`omp plugin install @plannotator/pi-extension@new`
Re-check the extension's `@earendil-works/*` import set after each upgrade
(the fork covers `pi-coding-agent` / `pi-ai` / `pi-agent-core`; a new pi-tui
import would be refused — see Notes).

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

Note: the Plannotator Inbox app itself launches omp sessions natively
(since 0.29.21); the launcher files above serve the in-extension Ask-AI
picker, which is still binary-name based.

## Layout

```
plannotator-compat/
├── package.json
├── README.md
└── launchers/
    ├── pi.cmd            # `pi` -> omp.exe + catalog overlay (Windows)
    ├── pi                # same, for git-bash
    └── pi-catalog.yml    # enabledModels overlay keeping RPC reply under 1 MiB
```
