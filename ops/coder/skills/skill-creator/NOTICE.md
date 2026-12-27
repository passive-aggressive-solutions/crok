# Modifications

This folder started from the upstream `skill-creator` skill at commit `ca45fc496a3436251f191354091d557da31c15b5` (Apache-2.0). `LICENSE.txt` is the upstream license.

Local changes:

- The evaluation and description scripts ask the local model gateway (`OLLAMA_BASE_URL`) for one completion. They do not start a hosted model CLI.
- The skill text tells the headless coder to do that loop in the current session. Its shell cannot start another coder process.
- Remote font and spreadsheet loads were removed from the review pages.
- A sample model id in `references/schemas.md` is `qwen3-coder:30b`.
