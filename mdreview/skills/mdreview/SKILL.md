---
name: mdreview
description: "Review or annotate a markdown file in the Plannotator browser UI via the backward-compatible /mdreview command."
---

# mdreview

Opens a markdown file in Plannotator's browser annotation UI. The user's
comments return as the next user turn.

Call it through `slash_proxy`:

```
slash_proxy({ command: "/mdreview <absolute-path>" })
```

Trigger: the user says `.mdreview`, "review this file", "annotate this", or
asks to comment on a markdown file. Infer the path from context, then stay
silent — the review feedback arrives as a new turn, so do not pre-empt it.

## Rules

- Only `.md` and `.mdx`. Relative paths resolve against the session cwd;
  prefer absolute paths.
- Add `--gate` only when the user wants the turn held until approval.
- If the command reports that Plannotator is missing, relay the path it
  printed and stop.
