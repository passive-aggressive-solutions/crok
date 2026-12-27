# Coder runner on the coder container

The Developer tab is on Diagnostics, then Deploys. An Owner or Admin of this install queues a task and picks the engine, OpenCode or Aider. OpenCode is the default. CROK stores the queue. This machine polls `https://crok.us.com` over port 443, runs one job, then pushes a branch and opens a pull request. It does not merge, deploy, or migrate.

Every pull request the runner opens starts with a risk level and a rollback plan (`src/lib/coder-risk-core.ts`): `Risk: LOW|MEDIUM|HIGH` from the changed paths (migrations, sign-in, packaging, CI, dependencies, infrastructure and API routes are HIGH; other server logic is MEDIUM; screens, docs and tests are LOW), then `Rollback:` with the steps for that level. CI fails a `coder/` pull request whose body is missing either (`scripts/coder-pr-check.mjs`, in the Typecheck job). The outbound allowlist for this container is in `ops/coder/egress/`.

OpenCode 1.19.5 is already installed here as user `opencode`, with the checkout at `/home/opencode/work/CROK`. The binary is `/home/opencode/.opencode/bin/opencode`. An interactive shell adds that directory from `.bashrc`. This unit sets `PATH` itself, because a service does not read `.bashrc`. The model comes from the job's tier. Fast is `qwen3-coder-30b-q4` through the GPU gateway's llama-swap translation. The gateway values stay in `gateway.env`. Do not put them in this unit.

Do not install this unit until the install owner has said yes and the production deploy that includes migration `0159` is up. The desk creates the credential. This file never contains one.

## Files on the coder container

Create them as root. Mode `0600`. Owner `opencode`.

`/etc/crok/coder-runner.env` has no credential. Example:

```
CROK_URL=https://crok.us.com
CROK_CODER_REPO=/home/opencode/work/CROK
```

`CROK_CODER_MODEL` is optional. A job uses the tier stored with it. An old value of `qwen3-coder:30b` is not on the allowlist, so the idle heartbeat names Fast instead.

`CROK_CODER_WARM_TIMEOUT_SEC` is optional. Unset means the runner waits 600 seconds for the job's model to load. The value is clamped between 30 and 1800 seconds. It belongs in this file, not in the unit.

`/etc/crok/coder-runner.token` is one line: the credential the Developer tab showed once. If the page was closed, revoke that row and create another. Do not pass this file on a command line.

If Cloudflare Access stands in front of `crok.us.com`, add a service token that may call `POST /api/coder-runner` and put the two values in files, not in the unit:

- `/etc/crok/coder-runner.cf-id`
- `/etc/crok/coder-runner.cf-secret`

The runner reads those paths when they exist. It sends them as the Access client headers. A LAN address is refused. The container still cannot reach production on port 3000, and production does not call this container.

`/home/opencode/.config/opencode/gateway.env` must exist before the unit starts. Mode `0600`. Owner `opencode`. The unit loads it with `EnvironmentFile` and does not start when the file is missing. The file holds `OLLAMA_BASE_URL` (the gateway https URL, ending in `/v1`) and `OLLAMA_GATEWAY_TOKEN`. Do not put those values in the unit or in this repository. `OLLAMA_GATEWAY_TOKEN` is the `coder` pair on the gateway (`LOCAL_AI_GATEWAY_TOKENS`), or the legacy single token until this holder is rotated. To rotate: add the new token on the gateway, restart the gateway, switch this file, restart the runner, then remove the old token and restart the gateway.

The unit sets `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/crok-gpu-ca.pem`. That file is the GPU gateway CA. TLS verification stays on.

`ExecStart` is `/usr/local/bin/node`. Node 22 is installed there. A symlink at `/usr/bin/node` is not required. `PATH` is `/home/opencode/.opencode/bin:/home/opencode/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, so `opencode`, `aider`, and `node` resolve under systemd. `aider` lives in `/home/opencode/.local/bin` after the uv install below. A service does not read `.bashrc`, which is why that directory is on the unit `PATH` the same way `.opencode/bin` is. This release changes the unit for that reason. Reinstall the unit once, then restart. A later change that only edits the runner script still does not need a new unit file.

On start, the runner writes a journal line when `opencode`, `aider`, `gh`, or one of those gateway variables is missing. It also names `OLLAMA_API_BASE` when that variable is missing or is not a local gateway base. When the CA bundle file is missing, the journal names `CROK_CODER_CA_BUNDLE` and does not print the path. The line names the command or the variable. It does not print the values. A job whose `opencode` or `aider` process cannot be spawned stores that reason in the job log (`spawn opencode ENOENT` or `spawn aider ENOENT`), with credential-shaped text removed. OpenCode jobs still run when Aider is not installed. An Aider job then fails with the spawn line. An Aider job whose CA bundle file is missing fails with that reason and Aider is not started.

## Install

From a checkout of the release that contains this unit:

```
install -o root -g root -m 0644 ops/coder/crok-coder-runner.service /etc/systemd/system/crok-coder-runner.service
systemctl daemon-reload
systemctl enable --now crok-coder-runner.service
```

`gh` must already be logged in as a user who can open a pull request on `passive-aggressive-solutions/crok`. The runner never runs `gh pr merge` and never force-pushes. `git fetch origin main` needs that same remote. That is the default. It stays the default until `CROK_CODER_FORGE=forgejo`.

## Forgejo pull requests

Unset `CROK_CODER_FORGE` keeps the GitHub path: `gh pr create` and `gh pr view` against `passive-aggressive-solutions/crok`.

Set `CROK_CODER_FORGE=forgejo` in `/etc/crok/coder-runner.env` to push the job branch to a Forgejo remote and open the pull request with `POST {CROK_FORGEJO_URL}/api/v1/repos/crok/CROK/pulls`. The runner reads an existing open pull request from that API between tries. The credential is a file. It is not an argument, it is not part of the remote URL, and it is not written to the journal. TLS verification stays on.

| Name | Unset means |
|---|---|
| `CROK_CODER_FORGE` | GitHub. `forgejo` selects Forgejo. |
| `CROK_FORGEJO_URL` | `https://192.0.2.27`. `https://git.example.com` is the same host. The value is the origin only. |
| `CROK_FORGEJO_REMOTE` | Git remote name `forgejo`. |
| `CROK_FORGEJO_TOKEN_FILE` | `/etc/crok/coder-forgejo.token`. One line, mode `0600`, owner `opencode`. |
| `CROK_FORGEJO_CA_FILE` | The system trust store. Set this to the Forgejo CA file when the certificate is self-signed. The journal names the variable and does not print the path. |

Add the remote once, as `opencode`, with no credential in the URL:

```
git -C /home/opencode/work/CROK remote add forgejo https://192.0.2.27/crok/CROK.git
```

`git fetch origin main` is unchanged. Point `origin` at Forgejo when this machine should fetch `main` from there, or leave `origin` on the GitHub mirror. The Forgejo push uses `CROK_FORGEJO_REMOTE`. Do not set `GIT_TRACE` on this unit.

The unit file does not change when the runner script changes. Do not reinstall the unit for a script change. This release does change the unit, because `PATH` has to include `/home/opencode/.local/bin` for Aider. Reinstall it once from the checkout that contains this file, then restart. After that, a script-only release is a restart: `systemctl restart crok-coder-runner.service`. A running process keeps the script it started with. `crok-change` is in this checkout. There is no separate skill sync.

`CROK_CODER_REPO` is the git dir the runner fetches. It is also the package-build checkout. The runner does not reset that working tree, clean it, or check out another branch in it. Each job gets a new worktree under `CROK_CODER_JOBS`. When that variable is unset the directory is `/home/opencode/work/crok-jobs`, next to the checkout and not inside it. Create it once, owner `opencode`, mode `0700`.

A failed job's worktree stays for 6 hours so it can be inspected, and the next job removes it sooner. A successful job removes its worktree when the pull request is open. The worktree is the only place a job writes. Untracked files left in the build checkout, including leftover `ops/coder/skills/` directories from an older job, are not copied in.

After this runner is on the branch the unit starts, restart once: `systemctl restart crok-coder-runner.service`. The unit file does not change. One time, as user `opencode`, remove untracked skill leftovers in the old checkout without moving its branch:

```
git -C /home/opencode/work/CROK clean -fd -- ops/coder/skills
```

That deletes only untracked files under `ops/coder/skills`. Tracked skills stay. Do not `git reset` that checkout. `git config user.name` and `git config user.email` for user `opencode` are the commit identity. Leave them as they are.

## What a job does

1. Poll `POST /api/coder-runner` with the credential.
2. If a job is already running, wait. The GPU loads one model at a time. The job's tier is the model. Fast is `qwen3-coder-30b-q4`. Heavy is `glm-4.5-air-q4`. Big is `qwen3-coder-480b-udq2`. A missing tier is Fast. Big takes minutes to load. Use Big for a scheduled or overnight job. The gateway translates the llama-swap id. The runner does not call any other model host.
3. Fetch `origin/main` without changing the checkout's branch. Add a git worktree for this job at `CROK_CODER_JOBS/<job id>` on `coder/<id>`, from `origin/main`, and run `npm ci` there. If the fetch, the worktree, or the install fails, the job fails and OpenCode does not start.
4. Wait until the job's model is loaded. The runner sends one short request for that llama-swap id to the same gateway base the engine uses. OpenCode uses `OLLAMA_BASE_URL`. Aider uses `OLLAMA_API_BASE`. The bearer is `OLLAMA_GATEWAY_TOKEN`. The request is one token and a short keep-alive. It does not send the repository. A 503, a Loading reply, or a dropped connection means the model is still loading. The runner honors `Retry-After` and waits at most 30 seconds between tries. About every 30 seconds the job log gains `waiting for model <id> to load, <N>s`. `CROK_CODER_WARM_TIMEOUT_SEC` is that wait. Unset means 600 seconds, clamped between 30 and 1800. If the model does not answer in time, the job fails with that reason and OpenCode or Aider is not started. TLS verification stays on. The runner process trusts `NODE_EXTRA_CA_CERTS`.
5. OpenCode or Aider, from the job's engine, only after that model answered. OpenCode is `opencode run --agent crok-headless` with the task. Never `--auto`. The branch already exists. The model is told to stay on it. Aider is the headless command in the next section. The log starts with `engine: opencode` or `engine: aider`. Fast, Heavy, and Big all wait. A missing tier is Fast.
6. For OpenCode, selected skills are linked into a cache directory and passed with `skills.paths`. External skill folders are turned off for that run. `crok-headless` still denies every skill except the ones on the job. For Aider, `crok-change` and `crok-review` are passed with `--read` when they are on the job.
7. After the engine exits, the runner commits allowed changes in the worktree. The command is `git add -- <paths>` and then `git commit -m` with the task's first line. The author is the git identity already set for user `opencode`. `git add .` is blocked for the model. If any changed path is under `.github/`, `.forgejo/`, or `migrations/`, or is `opencode.json`, `AGENTS.md`, or a `.env*` file, the job fails, nothing is committed, and nothing is pushed. The summary names the paths: `Refusing the job. These paths are not committed or pushed: ...`. Commits the model already made stay, and remaining allowed files are committed too. The log includes `git status --short`, with credential-shaped text removed and the tail cut. If the only committed files are generated (`ai-map/`, `src/routeTree.gen.ts`, `src/lib/build-info.generated.ts`, `src/lib/build-info.generated.json`), the job fails with `Only generated files changed.` A commit that changes a real file is pushed and a pull request is opened. The pull request title is the task's first line. Aider's own commit messages stay as Aider wrote them. That push is not the model. If there is no commit and no file to commit, the summary is `No change made: OpenCode finished without a commit, and the runner found no files to commit.` or the same sentence with Aider. A successful job removes its worktree. A failed worktree is kept for 6 hours or until the next job.

The engine run limit depends on the tier: 45 minutes on Fast, 150 on Heavy, and 240 on Big. Heavy and Big run their experts on the CPU. One Heavy completion took about 40 minutes on the GPU container, and an Aider round is at least two completions, so a 45-minute limit stopped Heavy jobs just before they finished. `CROK_CODER_JOB_TIMEOUT_MIN` in `/etc/crok/coder-runner.env` replaces the limit for every tier, clamped between 10 and 480. When the limit is reached, the job log and the error say so. The engine runs in its own process group. A stop sends SIGTERM to the engine and every tool it started, then SIGKILL 30 seconds later. If a tool keeps the output pipe open after the engine exits, the runner waits 10 seconds, then stops it and moves on. Cancel, the heartbeat, and the redacted log are the same for both engines.

The runner sends a heartbeat every 20 seconds for the whole job, including the clean start (`npm ci`), the model wait, and the push and pull request. The desk fails a running job after 180 seconds without one, so a slow `npm ci` no longer fails the job with "The runner stopped reporting." Each desk call gives up after 30 seconds, so one hung request does not stop the heartbeat. While a job runs, every poll names that job. If the desk has already failed it, the desk answers `lost`, claims nothing new, and the runner stops the child. A heartbeat sent mid-job never starts the next queued job.

When the engine exits, the journal gets one line, `child exit code=<n> signal=<SIGNAME or none>`. The line has no paths and no credentials. On a failure the runner also writes the last 64 KiB of that child's stdout and stderr, already redacted, to `<job worktree>.child.log` (mode `0600`) next to the kept worktree.

A non-zero exit with no commits, or a clean exit whose log shows a context overflow, a compaction, or a recovered stream, runs the original task once more in the same worktree. A signal, a protected path, or a second failure does not run again. The job log gains `coder runner: reissuing the task once`. The desk error for a recovered stream says the stream recovered and the process then exited. A signal says the process was stopped. Those two are not the same sentence.

OpenCode's generated config sets each llama-swap model's context to 65536 and its output to 16384, and it sets `chunkTimeout` and `headerTimeout` to 60 minutes with eight retries. Title and summary generation are off so they do not take the card beside the task. The desk instructions (`AGENTS.md`, `docs/ui-save-standard.md`, and `docs/ui-reuse.md`) are well under that window. The output budget used to equal the whole window, so a normal prompt overflowed llama-swap.

## Aider

Aider is the second engine. It runs only when the job's engine is `aider`. The package is `aider-chat` 0.86.2 on PyPI, Apache-2.0. The deploy does not install it. Install it once on the coder container as user `opencode`.

That install is the only time this machine needs the public network for Aider. After it, a job talks only to the GPU gateway and to GitHub. The runner starts Aider with `--no-analytics`, `--no-check-update`, `--no-show-release-notes`, `--no-detect-urls`, and `--no-browser`. It does not scrape URLs and it does not open a browser. `--disable-playwright` blocks the scraper browser. `--no-suggest-shell-commands` is set because `--yes-always` would otherwise accept a shell suggestion.

The model is `ollama_chat/` plus the job's llama-swap id, for the architect, the editor, and the commit-message model. Fast is `ollama_chat/qwen3-coder-30b-q4`. The runner passes `--edit-format` and `--editor-edit-format` for that id. Every tier is `diff`. Heavy GLM was `whole`, which rewrote every touched file: about 10k output tokens and 40 minutes for one 895-line file. Aider stays on `ollama_chat` and `OLLAMA_API_BASE`. The gateway's quiet-stream line on `/api/chat` is an empty assistant chunk, so litellm does not raise `KeyError: 'message'`. An OpenAI `/v1` base is not used for Aider. The same values are in `ops/coder/aider.model.settings.yml`, with `num_ctx: 65536`. The gateway answers Aider's `POST /api/show` for these ids, so Aider does not warn about a missing model and does not guess a format. Aider reads `OLLAMA_API_BASE` from `gateway.env`. That value is the gateway's Ollama root. It is not `OLLAMA_BASE_URL`, and it does not end in `/v1`. It does not contain a token. The runner copies `OLLAMA_GATEWAY_TOKEN` into `OLLAMA_API_KEY` for the Aider process only. The copy is not an argument and it is not written to the log.

Aider is Python. It does not read `NODE_EXTRA_CA_CERTS`. The runner sets `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` on the Aider process only. Both name one CA bundle that holds the public roots and the GPU gateway CA, so GitHub still verifies. TLS verification stays on. The default file is `/etc/ssl/certs/ca-certificates.crt`. `CROK_CODER_CA_BUNDLE` in `/etc/crok/coder-runner.env` names a different file. The journal names that variable and does not print the path.

Add the line to the existing gateway file. Mode stays `0600`. Owner stays `opencode`.

```
OLLAMA_API_BASE=https://the-gpu-gateway:11434
```

Use the real gateway host. Do not commit it, and do not put it in the unit.

`ops/coder/aider.conf.yml` and `ops/coder/aider.model.settings.yml` are the config and the local model settings. `.aiderignore` keeps generated files out of the edit, including `src/routeTree.gen.ts` and `src/lib/build-info.generated.*`. `--no-gitignore` stops Aider from rewriting `.gitignore`. `ops/coder/aider.env` is empty on purpose so Aider does not load a shop `.env`.

### Install Aider

Python is 3.12. `aider-chat` 0.86.2 does not run on Python 3.13. uv installs that interpreter and the package into an isolated tool environment. The executable is `/home/opencode/.local/bin/aider`.

Run this as root while the network is open. It switches to `opencode` so the files land in `/home/opencode`, not `/root`. If `uv` is not installed yet, install it first as that user from the uv docs, then run the second command. Do not put a token on the command line.

```
sudo -u opencode -H bash -lc 'export PATH="$HOME/.local/bin:$PATH"; uv python install 3.12; uv tool install --python 3.12 aider-chat==0.86.2; aider --version'
```

The version line should start with `aider 0.86.2`. Then reinstall the unit from this checkout so `PATH` includes `/home/opencode/.local/bin`, and restart:

```
install -o root -g root -m 0644 ops/coder/crok-coder-runner.service /etc/systemd/system/crok-coder-runner.service
systemctl daemon-reload
systemctl restart crok-coder-runner.service
```

Check the journal. A good start has no `coder runner: spawn aider ENOENT` line. The Runner tab then shows Aider and the version from `aider --version`.

### Trust the GPU gateway CA

One time, as root. This step does not change the unit. Do not reinstall the unit. Copy the gateway CA into the system store, rebuild the bundle, and restart the runner:

```
cp /etc/ssl/certs/crok-gpu-ca.pem /usr/local/share/ca-certificates/crok-gpu-ca.crt
update-ca-certificates
systemctl restart crok-coder-runner.service
```

`update-ca-certificates` writes the gateway CA into `/etc/ssl/certs/ca-certificates.crt` beside the public roots. If that bundle file is missing, the journal line names `CROK_CODER_CA_BUNDLE` and does not print the path. The Aider job is finished with that reason and Aider is not started, so the TLS failure is not retried. OpenCode jobs still run.

### What an Aider job does

The clean start is the same as OpenCode. If it fails, Aider does not start.

Then `aider` runs in the checkout. The task is `--message`. `--yes-always` answers the prompts. `--no-auto-lint` is set when no lint command is configured. `--test-cmd` and `--auto-test` run `npm run typecheck`. When the task names CROK test files under `src/` or `scripts/`, the command is typecheck plus those tests. `--no-auto-commits` is set: the runner stages the allowed files and commits them after Aider exits, the same as OpenCode. That saves one model call per edit (the commit message), which on Heavy was several minutes and was the call cut off at the limit in job 330c0cdf. `crok-change` and `crok-review` are `--read` files when they are on the job.

No commit fails the job. A generated-only commit fails the job. A real commit is pushed and a pull request is opened. The runner does not merge, deploy, or force-push. When the engine was stopped (run limit, cancel, or a crash) after real commits, the pull request is opened as a draft and says the engine's checks were not confirmed. On the GitHub path, `gh pr create` is tried three times (5 s and 20 s apart), and the job looks up an existing pull request between tries. Forgejo mode uses the same waits and reads the open pull request from the Forgejo API. If it still fails, the desk error names the pushed branch and the first error, redacted. Aider's `Scanning repo` progress frames are dropped from the job log, except the 100% line. The reissue check, the desk error, and the `<job>.child.log` beside a failed worktree all read the whole recent output, not just the last 5 seconds.

The Developer tab already shows a failed job, and it shows the error text. These summaries are stored as that error.

## Tiers and Lab GPU mode

The Tasks tab stores Fast, Heavy, or Big on the job. Fast is the default. The server maps that to one allowlisted llama-swap id. Only one model is loaded at a time. The gateway unloads Ollama or llama-swap before it loads the other. Big is for a scheduled or overnight job because the load takes minutes.

Lab GPU mode is off until an owner or admin of this install turns it on. Turning it on asks for step-up. The row is audited. While it is on, CROK refuses chat AI and receipt, document, and bid OCR so they do not take the card from this runner. A notice says the lab is testing larger local models and that more GPUs will let chat and OCR run beside the coder. Shop messages that do not call the model keep working.

## Soak test

The soak proves each tier can finish edits, run after run. It is `scripts/coder-soak.mjs`, started by `crok-coder-soak.timer` five minutes after the previous run ends. Each run:

1. Skips the round when `/etc/crok/coder-soak.pause` or `crok-soak/PAUSE` exists, when a Developer desk job has a live worktree in `crok-jobs`, or when the gateway's `/gpu` says the card is busy (chat, OCR, image, or another job). The desk always wins: if a desk job starts during a soak run, the soak stops its engine and records the run as `yielded`, which does not count toward a rate.
2. Picks the next run. Tiers alternate (Fast, Heavy). Under that, engines rotate (Aider, OpenCode), then four canned tasks: one doc line (cosmetic), one JSDoc line (single file), a first-line comment in two files, and a new helper plus its test (two new files).
3. Adds a worktree on a local `soak/<id>` branch from `origin/main`, runs `npm ci`, waits for the model like the runner, and runs the engine with the runner's own command line and prompt, under the same per-tier limit (45, 150, 240 minutes).
4. Checks the result: only the task's files changed, the exact content is there, and `npm run typecheck` plus the task's test pass. Anything else gets one failure class: `timeout`, `warm_failed`, `spawn_failed`, `tls`, `rate_limited`, `stream_drop`, `keepalive_parse`, `context_overflow`, `edit_format`, `engine_error`, `no_change`, `wrong_files`, `check_failed`, or `harness_error`.
5. Appends one line to `crok-soak/results.jsonl` and rewrites `summary.txt` and `summary.json`: success per tier and per tier and engine, the last 20, the current streak, the median minutes, and counts per class. A failed run keeps its redacted engine log in `crok-soak/logs/<id>.log`. The worktree and the local branch are removed every time.

The soak does not push, open a pull request, or call the CROK desk. It holds no CROK credential. It uses the same `gateway.env` as the runner, so the gateway sees the `coder` caller. `CROK_SOAK_PUSH=1` in `/etc/crok/coder-soak.env` makes a passing run push `soak/<id>` and delete it again, to test the push path. Other settings in that file: `CROK_SOAK_TIERS`, `CROK_SOAK_ENGINES`, `CROK_SOAK_JOB_TIMEOUT_MIN`, `CROK_SOAK_DIR`.

Turn on Lab GPU mode on the Developer tab before you start the soak, so chat and OCR stay off the card. Install, as root on the coder container, after the install owner says yes:

```
install -m 0644 /home/opencode/work/CROK/ops/coder/crok-coder-soak.service /etc/systemd/system/
install -m 0644 /home/opencode/work/CROK/ops/coder/crok-coder-soak.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now crok-coder-soak.timer
```

Read the result with `cat /home/opencode/work/crok-soak/summary.txt` or `sudo -u opencode node --experimental-strip-types /home/opencode/work/CROK/scripts/coder-soak.mjs --summary`. Pause with `touch /etc/crok/coder-soak.pause`, and resume by removing that file. Stop for good with `systemctl disable --now crok-coder-soak.timer`.

## Local skills

`crok-review` and `crok-change` are written in this repo, under `ops/coder/skills/`. Both are on by default on the Skills tab until someone turns one off. `crok-change` is the map and the finish checklist for an edit. `crok-review` is the read-only pass. Neither one calls a network service. The pin script does not overwrite them.

Logs posted back are redacted. A value that looks like a credential is replaced before it is stored.

## Skills pin

Vendored skills live in `ops/coder/skills`. To move the Anthropic pin, review the result, and commit it yourself:

```
node --experimental-strip-types scripts/update-coder-skills.mjs --commit <40-hex>
```

The script refuses the document skills and any license that is not Apache-2.0 or MIT. It does not commit.
