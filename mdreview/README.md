# mdreview — Markdown Review (Plannotator wrapper)

OMP external extension. `/mdreview <file.md>` opens the file in the Plannotator browser annotation UI and sends the resulting comments back to the agent as a new turn.

This extension is a thin wrapper. It has no HTTP server, no HTML and no chat sidebar of its own; every UI is Plannotator's.

---

## Usage

Say `.mdreview`, or ask to review a file. The model invokes `/mdreview <absolute-path>`.

Or run it in the TUI:

```
/mdreview D:/path/to/file.md
/mdreview D:/path/to/file.md --gate
/mdreview --help
```

| Form | Effect |
|---|---|
| `/mdreview <file.md>` | Open the annotation UI |
| `/mdreview <file.md> --gate` | Same, and hold the agent turn until the review is approved |
| `/mdreview <file.md> --json` | Accepted for compatibility; feedback goes to the agent, not stdout |
| `/mdreview --help` | Print usage |

Only `.md` and `.mdx` files are accepted. Relative paths resolve against the session working directory.

## Full Plannotator surface

`/mdreview` covers markdown annotation only. For HTML files, URLs, folders, code review and plan mode, call Plannotator directly:

| Command | Effect |
|---|---|
| `/plannotator-plan-mode` | Toggle plan mode |
| `/plannotator-annotate <file.md \| file.html \| https://... \| folder/> [--gate] [--json]` | Annotate a file, URL or folder |
| `/plannotator-review [--git \| --gitbutler] [--base <ref>] [--diff-type <type>]` | Code review of current changes, a directory or a PR URL |
| `/plannotator-last [--gate]` | Annotate the last assistant message |
| `/plannotator-inbox` | Open the Plannotator Inbox and brief the agent on it |

## Workflow

1. Run `/mdreview <file.md>`. The browser opens automatically.
2. Select text and add inline comments.
3. Submit the annotations. The browser closes.
4. Return to the terminal. The agent receives the feedback and starts a new turn.

## Requirements

Install the official package once; it registers itself through the plugin
system, so it does **not** appear in `settings.json`:

```
omp plugin install @plannotator/pi-extension
```

The wrapper then resolves Plannotator at
`C:/Users/common/.omp/plugins/node_modules/@plannotator/pi-extension`
(the default in `src/main.ts`). Register only this wrapper in
`~/.omp/agent/settings.json`:

```json
{
  "extensions": [
    "D:/.ai/OMP/src/omp-extensions-public/mdreview"
  ]
}
```

Set `MDREVIEW_PLANNOTATOR_DIR` to use another install:

```yaml
env:
  MDREVIEW_PLANNOTATOR_DIR: "D:/path/to/@plannotator/pi-extension"
```

On an omp fork no compat layer is needed for the official extension:
the fork's legacy-Pi compat remaps its `@earendil-works/*` imports at
load time (see `../plannotator-compat/`).

## Architecture

- `/mdreview` is registered directly by this extension. No `slash_proxy` hop is needed for TUI use.
- Plannotator is imported lazily, on the first command, through an absolute `file://` URL. The extension always loads, even when Plannotator is missing or unbuilt. Resolution order: `MDREVIEW_PLANNOTATOR_DIR`, then `C:/Users/common/.omp/plugins/node_modules/@plannotator/pi-extension`, then the compiled-in default; a candidate counts only if `plannotator-browser.ts` sits beside it.
- The wrapper imports three modules from that directory: `plannotator-browser.ts` (the UI server), `generated/prompts.ts` (feedback text) and `generated/config.ts`.
- The command calls Plannotator's `openMarkdownAnnotation` with the same eight arguments as `/plannotator-annotate`, then applies the same result branches (approved / feedback / skipped).
- Feedback is delivered with `pi.sendUserMessage(getAnnotateFileFeedbackPrompt(...))`, so it starts a turn like the original `/mdreview` did, and it reaches the **live** omp session — no subprocess.
- An import is used rather than a forwarded slash command because the omp ExtensionAPI exposes command *registration* and listing metadata only; there is no dispatch entry point (`scheduleSlashCommand`, omp issue #1560).

## Files

| File | Purpose |
|---|---|
| `src/main.ts` | Extension entry. Argument parsing, path validation, Plannotator delegation. |
| `skills/mdreview/SKILL.md` | Skill. Tells the model when and how to invoke the command. |
| `README.md` | This file. |