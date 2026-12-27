# Local coding model

OpenCode can edit this repository with a model that stays on the machine. The project file is `opencode.json`. A coder job picks a tier. Fast is Qwen3-Coder 30B Q4 through the shop model gateway's OpenAI-compatible endpoint. The gateway translates that llama-swap id. The instructions it loads are `AGENTS.md`, `docs/ui-save-standard.md`, and `docs/ui-reuse.md`.

## What you set

Install OpenCode 1.19. The gateway serves the llama-swap tiers. Fast is Qwen3-Coder 30B Q4.

`OLLAMA_BASE_URL` is the gateway https URL and ends in `/v1`. `OLLAMA_GATEWAY_TOKEN` is this runner's bearer. On the gateway that value is the `coder` pair in `LOCAL_AI_GATEWAY_TOKENS`, or the legacy `GATEWAY_TOKEN` (caller `default`) until this holder is rotated. On the coder machine (the coder container) both live in `/home/opencode/.config/opencode/gateway.env`. That file must exist. Mode `0600`. Owner `opencode`. The coder unit loads it with `EnvironmentFile` and does not start when the file is missing. `opencode.json` keeps `{env:OLLAMA_BASE_URL}` and `{env:OLLAMA_GATEWAY_TOKEN}`. That is the substitution OpenCode documents in the [Variables](https://opencode.ai/docs/config/) section. A shop address or token stays out of the file.

To rotate the coder token: add the new `coder` value on the gateway (keep the old one), restart the gateway, write the new value in `gateway.env`, restart the runner, then remove the old value and restart the gateway. The runner still sends one bearer. The journal on the gateway names `coder` and does not print the token.

A private gateway certificate is trusted with `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/crok-gpu-ca.pem`. The coder unit sets that path. TLS verification stays on.

The server context is 65536. `opencode.json` records that window on each listed model, and an output budget of 16384 so the prompt plus the completion still fits. OpenCode waits up to 60 minutes for response headers and between stream chunks, and it retries a 429. Title and summary generation are off. The GPU is one RTX 4090 (the GPU container). Ollama and llama-swap do not stay loaded together. The gateway unloads one before it loads the other, so only one model is on the card. Fast can take about 30 seconds to load. Big takes minutes. Heavy sits between them, with some experts in memory. A Heavy first completion can take about 20 minutes before the first token. The gateway keeps that stream open (default 60 minutes of silence) and writes a keep-alive while llama-swap is quiet. On the OpenAI stream that is an SSE comment, `: ping`. On the Ollama stream it is an empty assistant chunk (`message.content` empty, `done` false), which is what litellm's `ollama_chat` parser accepts. Aider stays on `ollama_chat`.

`opencode.json` enables only the `ollama` provider and selects `ollama/qwen3-coder-30b-q4`. A job replaces that with the tier's id. OpenCode 1.19 reads a `provider` block whose `npm` is `@ai-sdk/openai-compatible` and whose `options` set `baseURL` and `apiKey` ([Providers](https://opencode.ai/docs/providers/)). The `apiKey` is the bearer token. No cloud provider is enabled. The runner does not call a model outside the gateway.

## The machine

Install Node 22 and run `npm ci` from the repository root before a model run. Leave `DATABASE_URL` unset. Node 22 is the version CI installs (`node-version: "22"` in `.github/actions/ci-setup/action.yml`) and the version `AGENTS.md` names. This repository has no `.nvmrc` and no `engines` field in `package.json`. If `node` or `npm` is missing, the model stops and reports that. It does not commit.

## What the model is allowed to do

`default_agent` is `build`. Interactive OpenCode keeps asking. Edits ask first. Shell commands ask first, except a short allowlist: read-only git (`status`, `diff`, `log`, `show`, `rev-parse`, `ls-files`, `blame`, `remote -v`) and the test, typecheck, and build commands from `AGENTS.md`.

These are blocked, not merely asked:

- `git push --force` (including `-f`, `-uf`, `-fu`, and `--force-with-lease`, in either argument order)
- `git merge`, including a merge into `main`
- `rm -rf`
- anything that runs `seed-sample` (that covers `crok seed-sample --replace`)
- `printenv` and `env`
- commands that echo or otherwise contain `TOKEN` or `SECRET` (that covers `BETTER_AUTH_SECRET`, other `CROK_SECRET*` names, and gateway and ingest tokens) or `DATABASE_URL`
- reading or editing `.env` files, including through an allowed git command such as `git diff .env`
- editing `.github/workflows` or `.github/actions`
- fetching or searching the web
- paths outside this repository

## Headless runs

`opencode run` with no `--auto` rejects every permission that resolves to `ask`. The 1.19.5 run command replies `reject` on `permission.asked` unless `--auto` is set, and `--auto` replies `once`, which approves the ask. Explicit `deny` never becomes an ask, so `--auto` does not lift it. That is why the first unattended run needed `--auto`, and why `--auto` is too loose. Do not pass `--auto`.

Use the `crok-headless` agent. It is a primary agent with its own `permission` block, merged after the global rules so its rules win on a match. The block is only `allow` and `deny`, so a headless run has nothing to prompt for:

```
opencode run --agent crok-headless "task"
```

Run that from the repository root. The agent may edit files inside this working tree. It may not edit `.github/**`, `migrations/**`, `.env*`, `opencode.json`, or `AGENTS.md`. Paths outside the tree hit `external_directory`, which is `deny`. `webfetch` and `websearch` are `deny`.

Shell commands are denied except this list. Patterns such as `git status *` and `npm run typecheck *` end in a space and a star, which matches the command with or without arguments. Each command in a chain is checked, and one deny rejects the whole call.

- read-only git: `status`, `diff`, `log`, `show`, `rev-parse`, `ls-files`, `blame`, `remote -v`
- `git checkout -b <branch>` (the runner already creates the job branch; stay on it)
- `git add <path>` for a path inside the tree. `git add -A`, `git add --all`, `git add -u`, and `git add .` are denied, and so is `git add` of `.github`, `migrations`, `.env`, `opencode.json`, or `AGENTS.md`
- `git commit -m "message"` (a bare `git commit` is denied, so an editor does not open; `--amend` and `--no-verify` are denied)
- `npm ci`, `npm run typecheck`, `npm test`, `npm run test`, `npm run test:app`, `npm run build`
- `node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test <file.test.ts or file.test.mjs>` (the other flag order used by `npm run test` is allowed too). That is how a help change runs `screen-help`, `help-mode`, `helper-layout`, and `save-standard`, and how a schema change runs `scripts/schema-drift.test.mjs`
- `node scripts/ai-map.mjs` and `node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test scripts/ai-map-drift.test.mjs`, so a change can rebuild `ai-map/` and run the generator check. `ai-map/` is gitignored. No other `node scripts` command is allowed

`git push`, `git merge`, `rm -rf`, `seed-sample`, `printenv`, `env`, and any command containing `TOKEN`, `token`, `SECRET`, `secret`, or `DATABASE_URL` are denied even when an earlier allow would have matched. The operator pushes the branch. The agent does not.

OpenCode 1.19 applies the `permission` key. Pattern rules use `*` and `?`, and the last matching rule wins. `webfetch` is a single action, not a URL map. See [Permissions](https://opencode.ai/docs/permissions/), [Agents](https://opencode.ai/docs/agents/), and the [`opencode run --agent`](https://opencode.ai/docs/cli/) flag. The file's schema is [https://opencode.ai/config.json](https://opencode.ai/config.json). That schema also describes a `providers` block (`package`, `settings`) and a `permissions` list. OpenCode 1.19 reads `provider`, `npm`, `options`, and `permission` ([Config](https://opencode.ai/docs/config/)). The 1.19.5 behavior those pages describe is in the tag `v1.19.5` sources: [`permission/index.ts`](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/permission/index.ts) (`findLast`, so the last matching rule wins), [`wildcard.ts`](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/util/wildcard.ts) (a trailing ` *` makes arguments optional), [`agent.ts`](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/agent/agent.ts) (agent rules are appended after the global rules), and [`run.ts`](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/cli/cmd/run.ts) (`permission.asked` is `reject` unless `--auto`, which replies `once`).

## What the model must not change

The working rules are the hard rules in `AGENTS.md`. In short: schema changes go through the next free migration (list `migrations/` or read `ai-map/mig.tsv` for the highest number; `0156` stays reserved and `0178` stays unused), authentication stays on, screens fit one screen, clocks stay on device-local time, the product name stays CROK, test data stays synthetic, and AI calls stay on the local model. Do not turn off the `ai_access` append-only lock. Do not force-push, merge, or edit CI.

## Developer tab

Diagnostics, then Deploys, then the Developer tab. The same people who can open Deploys can use it: the install owner, or an Owner or Admin of that owner's shop. The server checks that again on every call. Anyone else gets a refusal.

The tab has three inner tabs. Tasks takes a free-text task, an engine (OpenCode or Aider), a tier, and up to four skills, then queues it. The tier is stored on the job. Fast is the default. Heavy and Big are the other choices. A missing or unknown tier is Fast. The server maps the tier to one llama-swap id. The allowlist stays on the server. The client cannot name a model. Skills lists the library and turns each one on or off. That switch saves on change. Runner shows the last heartbeat from the coder container, the model, which engines the machine reported, the Aider version when Aider is available, and whether the runner is idle, busy, or quiet. Create credential is its own verb. The value is shown once. The database stores a hash and a short prefix. Times on the tab use the device clock.

Lab GPU mode is the switch on this tab and on Local AI. It is off until an owner or admin of this install turns it on. Turning it on asks for the same step-up as other admin confirms. Turning it off does not. The change is audited. While it is on, chat AI and receipt, document, and bid OCR are refused on the server, with a short notice on those screens and in the rotating header. Shop chat that does not call the model keeps working. Embeddings stay on the CPU embedder. The coder job is the work that should have the card. Picture jobs still use the card lock, so run a Big job when pictures are quiet.

CROK keeps the queue. the coder container cannot reach production on the LAN, and production does not call the coder container. The runner in `scripts/coder-runner.mjs` polls `https://crok.us.com/api/coder-runner` over port 443 with the credential. Install steps are in `ops/coder/README.md`. `/home/opencode/.config/opencode/gateway.env` must exist, mode `0600`, owner `opencode`. The unit sets `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/crok-gpu-ca.pem` and starts `/usr/local/bin/node` with `opencode` and `aider` on `PATH` (`/home/opencode/.opencode/bin` and `/home/opencode/.local/bin`). One job runs at a time. The rest stay queued. A running job that stops reporting for three minutes is marked failed so the queue can move. On start, the runner logs when `opencode`, `aider`, `gh`, or a gateway variable is missing, and it names the variable without printing the value. A spawn that cannot find `opencode` or `aider` is stored in the job log as the command and the error code.

Before OpenCode or Aider starts, the runner asks the gateway to load that job's model. Fast, Heavy, and Big all wait. The request is one token for the tier's llama-swap id, on the same base that engine uses, and it does not send the repository. A 503, a Loading reply, or a dropped connection keeps the wait going. `Retry-After` is honored. About every 30 seconds the job log records `waiting for model <id> to load, <N>s`. `CROK_CODER_WARM_TIMEOUT_SEC` is the limit in seconds. Unset means 600, and the value is clamped between 30 and 1800. If the model is not ready, the job fails and the engine is not started. The runner's own Node process trusts `NODE_EXTRA_CA_CERTS`. TLS verification stays on.

The model command for an OpenCode job is `opencode run --agent crok-headless`. The runner does not pass `--auto`. It does not reset or clean the checkout at `CROK_CODER_REPO`. That tree is shared with the package build. Each job fetches `origin/main` and adds its own git worktree under `CROK_CODER_JOBS` (the default is `/home/opencode/work/crok-jobs`) on branch `coder/<id>`, then runs `npm ci` there. The engine's working directory is that worktree, so untracked files in the build checkout are not inherited. After the engine exits, the runner commits allowed changes with `git add -- <paths>` and `git commit -m` using the task's first line and the git identity already configured for the coder user. For the model, git add . is blocked. The runner refuses the job, with no commit and no push, when a changed path is under `.github/` or `migrations/`, or is `opencode.json`, `AGENTS.md`, or a `.env*` file. The summary lists those paths. Commits the model already made stay, and the runner commits any remaining allowed files. A commit of only generated files (`ai-map/`, `src/routeTree.gen.ts`, `src/lib/build-info.generated.ts`, `src/lib/build-info.generated.json`) fails with `Only generated files changed.` and is not pushed. An exit with no commit and no files to commit fails (`No change made: OpenCode finished without a commit, and the runner found no files to commit.`). A successful job removes its worktree. A failed worktree is kept for 6 hours or until the next job, whichever comes first. Nothing in this path merges, deploys, or runs migrations.

A job has an engine and a tier. OpenCode is the default engine. Fast is the default tier. Aider is the other engine, `aider-chat` 0.86.2, Apache-2.0. The Tasks tab puts the engine and the tier next to the task. Big shows a note that loading takes minutes and that it is for a scheduled or overnight job. History and the log name the engine and the tier. The Runner tab shows which engines the coder container reported, including the Aider version. Aider uses the same clean start, the same timeout, cancel, heartbeat, and redacted log. Install steps are in `ops/coder/README.md`. Python does not read `NODE_EXTRA_CA_CERTS`. The Aider process gets `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE`, aimed at the system bundle. The one-time step that installs the gateway CA into that bundle is in `ops/coder/README.md`. The model stays on the GPU gateway. `OLLAMA_API_BASE` in `gateway.env` is the only API base Aider is given. The flags include `--no-analytics`, `--no-check-update`, `--no-detect-urls`, and `--no-browser`. Architect mode uses the job's tier for the architect, the editor, and the commit-message model.

## Tiers

The gateway already translates these llama-swap ids. CROK does not add another model host.

| Tier | Model id | What to expect |
| --- | --- | --- |
| Fast | `qwen3-coder-30b-q4` | 30B on the card. This is the default. `qwen3-coder-30b-q5` is the other full-GPU 30B quant on the gateway. The desk does not select it. |
| Heavy | `glm-4.5-air-q4` | Larger. Some experts stay in memory. `gpt-oss-120b-mxfp4` is the other heavy id on the gateway. The desk uses one id so one model loads. |
| Big | `qwen3-coder-480b-udq2` | Largest coder quant. Loading takes minutes. Use it for a scheduled or overnight job. |

Only one model is loaded at a time. A second chat during a load does not start another load. The runner waits for the job's model before it starts OpenCode or Aider, up to `CROK_CODER_WARM_TIMEOUT_SEC` (600 seconds unless that value is set, clamped between 30 and 1800). A 429 during that wait is retried with `Retry-After`. The engine run limit starts when the engine starts: 45 minutes on Fast, 150 on Heavy, 240 on Big, or `CROK_CODER_JOB_TIMEOUT_MIN` when set, and a Big load can use the first several minutes of the wait. One failed run with no commits is started again, once, on the same worktree. The journal records the child exit code and signal, and a failed run keeps the last 64 KiB of child output beside the worktree.

## Skills

OpenCode 1.19.5, tag `v1.19.5`, loads `SKILL.md` folders. The scan is in [`packages/opencode/src/skill/index.ts`](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/skill/index.ts):

- `.opencode/skill/**/SKILL.md` and `.opencode/skills/**/SKILL.md`
- `.claude/skills/**/SKILL.md` and `.agents/skills/**/SKILL.md`, unless `OPENCODE_DISABLE_EXTERNAL_SKILLS` is set
- every directory in `skills.paths`
- `skills.urls`, which downloads over the network. This desk does not use that.

A skill whose permission is deny is hidden. `crok-headless` keeps `"skill": { "*": "deny" }`. The runner merges a one-job config that allows only the selected names, and it points `skills.paths` at those folders. The deny rule stays first so the last matching name is the one that is allowed.

The folders in the repo are under `ops/coder/skills/`. They are not in `.opencode/skills/`, so an interactive session does not load the whole library. `node --experimental-strip-types scripts/update-coder-skills.mjs --commit <40-hex>` copies a newer upstream commit into the skills that were not edited locally, and updates that pin. It leaves `skill-creator` and `mcp-builder` in place. It refuses a license that is not Apache-2.0 or MIT, and it refuses `docx`, `pdf`, `pptx`, and `xlsx`. It does not commit. `node --experimental-strip-types scripts/refresh-coder-skill-docs.mjs` re-downloads the mcp-builder snapshots and refuses them when the scan still finds a hosted model or a fetch. The runner does not run either script.

Pinned from `anthropics/skills` at `ca45fc496a3436251f191354091d557da31c15b5`:

| Skill | License | Why it is here |
| --- | --- | --- |
| frontend-design | Apache-2.0 | Local design instructions for a screen change. One sentence no longer names a hosted product. |
| webapp-testing | Apache-2.0 | Local Playwright instructions. The headless shell list still does not grow to cover arbitrary Python. |
| skill-creator | Apache-2.0, edited | Draft and revise a skill in this session. The optional scripts ask the local model gateway. They do not start a hosted model. |
| mcp-builder | Apache-2.0, edited | Build a server from the pinned snapshots in the skill folder. It does not fetch, and it does not install a package. |
| crok-review | Original, in this repo | A local review against `AGENTS.md`. It does not call another model. |
| crok-change | Original, in this repo | A local map and finish checklist for an edit. On by default, the same way `crok-review` is. It does not call another model. |

Left out of `anthropics/skills` at that same commit:

| Skill | Why it is not here |
| --- | --- |
| docx, pdf, pptx, xlsx | Source-available. The license is not open source. It forbids copying the skill out of Anthropic's services. |
| claude-api | Apache-2.0, and it is the hosted model API. |
| web-artifacts-builder | Apache-2.0, for hosted artifacts. |
| academy-guide | Apache-2.0, and it sends people to a hosted academy. |
| brand-guidelines | Apache-2.0. It applies that vendor's brand. |
| theme-factory, canvas-design, algorithmic-art, slack-gif-creator, internal-comms | Apache-2.0, and they are not how this shop changes code. |
| discernment-nudge | Apache-2.0. It appends follow-up questions. It is not a coding step. |
| doc-coauthoring | No license file in the skill folder. |

Doc snapshots, licenses, and the pages that were left out are listed in `ops/coder/skills/mcp-builder/docs/SOURCES.md`.
