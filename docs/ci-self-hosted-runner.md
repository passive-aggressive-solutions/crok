# CI runner on the deploy container

The git server is Forgejo at https://192.0.2.27/crok/CROK. https://git.example.com is the same host. GitHub `passive-aggressive-solutions/crok` is a push mirror of `main` and tags, and it still accepts branches.

Merge checks for that Forgejo repo are `.forgejo/workflows/ci.yml`. They run on this container. The mirror still has `.github/workflows/ci.yml`. The deploy runner already on this container is a different service and must stay that way. The registration commands further down are the GitHub Actions listener for the mirror workflow and the deploy jobs. A Forgejo Actions listener uses the same user, the same `crok-ci` label, and registers with the Forgejo instance instead of the GitHub URL.

the deploy container (`crok-deploy`, `192.0.2.35`) already runs one GitHub Actions runner as user `runner`, with labels `self-hosted`, `crok-prod`, and `crok-staging`. That process SSHes to production and staging. Do not add CI jobs to it.

Add a second runner registration on the same container:

| | Deploy runner (already installed) | CI runner (add this) |
|---|---|---|
| Linux user | `runner` | `runner-ci` |
| Home | `/home/runner` | `/home/runner-ci` |
| Runner name | (existing) | `crok-ci` |
| Custom label | `crok-prod`, `crok-staging` | `crok-ci` |
| Also has | `self-hosted`, `linux`, architecture | `self-hosted`, `linux`, architecture |
| systemd | the existing unit | a second unit, below |

GitHub matches `runs-on` as an AND. CI asks for `[self-hosted, linux, crok-ci]`. The deploy runner does not have `crok-ci`, so it will not pick those jobs up. Deploy jobs ask for `crok-prod`, `crok-staging`, or `crok-staging-2`, so they will not land on the CI runner. `crok-staging-2` is a separate runner for the second staging server. It is not this CI runner, and it does not have to live on the deploy container. Do not put that label on the runner that already has `crok-prod` and `crok-staging`, or the two staging deploys cannot overlap.

Checks stay **queued** ("Waiting for a runner") until a service with those labels is Idle. They do not fall back to GitHub-hosted runners. The required check name is still `typecheck · test · build` (middle dot, not a hyphen). That name is the last job in the workflow. It does no compile and no test of its own: it fails unless typecheck, schema drift, every test shard, and the production build all succeeded. Do not rename it, and do not point branch protection at the other job names. The workflow also starts on `merge_group`, so a merge queue runs these same jobs on the same runners.

## Before the check can pass

1. User `runner-ci` exists, cannot sudo, and cannot read `/home/runner`.
2. Packages below are installed.
3. A second runner is registered for CI, name `crok-ci`, custom label `crok-ci` only. On Forgejo that repo is `crok/CROK`. On the GitHub mirror it is `passive-aggressive-solutions/crok` (not an org runner).
4. Its systemd service is enabled and active, including after a reboot of the deploy container.
5. In GitHub → Settings → Actions → Runners, `crok-ci` is Idle and its labels include `self-hosted`, `linux`, and `crok-ci`, and do not include `crok-prod`, `crok-staging`, or `crok-staging-2`.
6. The deploy runner's labels are unchanged. It does not have `crok-ci`.
7. Settings → Actions → General → Fork pull request workflows: leave **Run workflows from fork pull requests** off.

No repository secret has to be added for the merge check. Do not put deploy SSH keys or `CROK_RELEASE_GPG_KEY` on this user.

## User

Run as root on the deploy container:

```bash
adduser --disabled-password --gecos "CROK CI runner" --shell /bin/bash runner-ci
chmod 700 /home/runner
id runner-ci
```

`id` should show only the group `runner-ci`. Do not add this user to `sudo`, `docker`, `adm`, or `runner`. Do not copy `/home/runner/.ssh` or any deploy key. Do not create `~/.ssh/config`. `chmod 700 /home/runner` keeps the existing deploy keys unreadable by `runner-ci`; the deploy service runs as `runner` and can still read its own home.

`runner-ci` has no password and no sudo. Do not run the listener as root.

There is no `DATABASE_URL` for this user, in `~/.bashrc`, in a systemd drop-in, or anywhere else. CI's production build runs `npm run build`, which applies migrations when `DATABASE_URL` is set. The job fails on purpose if it sees that variable. the database container (Postgres) stays closed to `192.0.2.35`, the same rule as today.

## Packages

The container is the existing Debian or Ubuntu LXC. Do not install a system Node, pnpm, Postgres, or Docker.

The merge check needs these. `bash`, `coreutils`, and `dpkg` are already part of the base system; leave them installed (`dpkg-deb` and `sha256sum` come from them).

```bash
apt-get update
apt-get install -y ca-certificates curl tar gzip git
```

Install the rest once, on the same container, so the other workflows that share this runner do not fail later:

| Package | Used by |
|---|---|
| `xz-utils` | `release.yml` (the Node tarball inside the `.deb` build) |
| `python3` | `security.yml` (Python 3.10 or newer for the Semgrep virtualenv; no pip packages) |
| `gh` | `release.yml` |

```bash
apt-get install -y xz-utils python3
apt-get install -y gh || true
```

If `gh` is not in the distro repo (Debian stable often does not ship it), use GitHub's apt archive:

```bash
apt-get install -y wget
mkdir -p -m 755 /etc/apt/keyrings
wget -qO- https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | tee /etc/apt/sources.list.d/github-cli.list >/dev/null
apt-get update
apt-get install -y gh
```

Do not run `gh auth login` as `runner-ci`. Workflows pass `GH_TOKEN` for that job only.

Confirm:

```bash
command -v git curl tar gzip xz dpkg-deb sha256sum jq python3 gh
```

### Node and npm

Do not `apt-get install nodejs`. The CI job runs `actions/setup-node` with Node **22**, which unpacks Node into the runner tool cache on first use. `npm` is the npm bundled with that Node. The repo uses `package-lock.json` (`npm ci`). It does not use pnpm or Yarn. Corepack is not required.

A compiler toolchain is not required. Current Linux x64 dependencies ship prebuilds. If `npm ci` ever fails asking for `node-gyp`, install `build-essential` and rerun the job. That is not the case for this lockfile on glibc amd64.

### Postgres, Docker, service containers

Not used. Do not install `postgresql-client`, a Postgres server, or Docker for this runner.

Tests run PGLite inside the Node process (data files from the `npm ci` install). No workflow uses a `services:` block. `npm run build` skips migrations when `DATABASE_URL` is unset, which is what CI wants.

A later change that adds a Postgres service container would need Docker on the LXC, Proxmox features `nesting=1` and `keyctl=1`, and `runner-ci` in the `docker` group. Do not turn that on for this runner. Nested Docker is how a job would get a privileged daemon on the container.

## Disk and RAM

`runner-ci` and `runner` share the deploy container's CPU and RAM. One runner process runs one job at a time. CI on `crok-ci` and a deb build on `crok-prod` can run together.

- RAM: 8 GB on the container. A typecheck plus Vite build peaks around 3 GB, and a package build on the other runner can do the same at the same time. 4 GB is enough only when nothing else is building, and it is tight.
- CPU: 2 vCPU will finish inside the 30 minute CI timeout. 4 vCPU is the comfortable size.
- Disk: at least 20 GB free on the filesystem that holds `/home/runner-ci`, on top of what the deploy runner already uses. Each job workspace (a `node_modules` tree and, for the build job, the Vite output) is about 2 GB and is deleted at the end of that job. These may stay, and can be deleted while the runner is idle if the disk fills: the npm cache at `~/actions-runner/_work/_tool/crok-npm` (about 1 GB once warm), the setup-node toolchain in that same `_tool` directory, and `~/.cache/crok-packaging` (Node tarballs from a release build, checksummed before use). `~/.npm` is not the CI cache anymore. After one green CI run has filled `_tool/crok-npm`, `~/.npm` can be removed.

No disk is reserved for Postgres data or Docker images.

## Register it and run the service

Outbound HTTPS only. No port is opened on the container. The GitHub listener long-polls GitHub. A Forgejo listener on this LAN reaches `192.0.2.27` and `git.example.com`. the deploy container already has the GitHub path for the deploy runner. `runner-ci` needs the same GitHub hosts when it serves the mirror: `github.com`, `api.github.com`, `codeload.github.com`, `*.githubusercontent.com`, `registry.npmjs.org`, and `nodejs.org`. The security scan also reaches `pypi.org`, `files.pythonhosted.org`, `semgrep.dev`, and `api.osv.dev`.

In a browser, as someone who can administer the repo: `https://github.com/passive-aggressive-solutions/crok/settings/actions/runners/new` → Linux → x64. Copy the download URL, the `sha256sum -c` line, and the token from that page. Ignore the `./config.sh` and `./run.sh` lines the page prints; the block below sets the label and the service. The token is a one-hour registration token, not a personal access token.

As `runner-ci` (the tarball must be owned by this user, not root):

```bash
sudo -u runner-ci -H bash
cd ~
mkdir actions-runner
cd actions-runner
# paste the curl, the sha256sum -c line, and the tar command from the GitHub page
# stop if the checksum does not match
exit
```

Still as `runner-ci`, from `~/actions-runner`, with the token from that page:

```bash
sudo -u runner-ci -H bash -c 'cd ~/actions-runner && ./config.sh \
  --url https://github.com/passive-aggressive-solutions/crok \
  --token PASTE_THE_REGISTRATION_TOKEN \
  --name crok-ci \
  --labels crok-ci \
  --work /home/runner-ci/actions-runner/_work \
  --unattended'
```

`--labels crok-ci` adds the custom label. GitHub also attaches `self-hosted`, `linux`, and an architecture label (`X64` or `x64`, depending on the runner version). CI does not match on the architecture label, so that spelling does not matter. Do not pass `--no-default-labels`. Do not pass `crok-prod`, `crok-staging`, or `crok-staging-2`. Do not pass `--ephemeral` (that unregisters after one job). Do not pass `--replace` on the first install.

As root, from that directory:

```bash
cd /home/runner-ci/actions-runner
./svc.sh install runner-ci
./svc.sh start
./svc.sh status
systemctl is-enabled 'actions.runner.*crok-ci.service'
```

`install` enables the unit, so a CT reboot brings it back. `is-enabled` should print `enabled`. Status should be active, and the GitHub runners page should show Idle within a minute.

Logs:

```bash
systemctl status 'actions.runner.*crok-ci*'
```

Two listeners on the container:

```bash
ps -u runner -u runner-ci -o user,pid,cmd | grep Listener
```

Leave the deploy unit alone.

To register again later: `./svc.sh stop`, then as `runner-ci` run `./config.sh remove` with the removal token from that runner's settings page, then `config.sh` and `./svc.sh start` again.

## What runs on `crok-ci`

| Workflow | Job | Permissions |
|---|---|---|
| `.github/workflows/ci.yml` | `typecheck · test · build` (aggregator), plus Typecheck, Schema drift, Tests (three shards), Production build | `contents: read` |
| `.github/workflows/deploy-self-host.yml` | `Check self-host deploy flag` | `contents: read` |
| `.github/workflows/release.yml` | draft GitHub release of the `.deb` files | `contents: write` |
| `.github/workflows/security.yml` | `Security scan` (not a merge check) | `contents: read` |

The deb build, the signature, and the production SSH deploy stay on user `runner` with labels `crok-prod` and `crok-staging`. The first staging deploy uses the `crok-staging` label on that same runner. The second staging deploy uses a runner labelled `crok-staging-2`. The gate used to be a GitHub-hosted job so a disabled `CROK_SELF_HOST_DEPLOY` flag would not queue that runner. The gate is now this CI runner for the same reason: the flag check is a few seconds of shell, and `crok-prod` is queued only when a manual production deploy is actually going to run. A green CI run on `main` queues the staging runners only when `CROK_SELF_HOST_DEPLOY_STAGING` is `true`. That run does not queue production. Production is a manual run on `main` with the full commit SHA. The pre-update dump still happens inside `crok update` on the server.

## Security scan

`.github/workflows/security.yml` runs on pull requests and on pushes to `main`. It does not start on `merge_group`. It is not one of the seven merge checks, and branch protection does not list it. The same `crok-ci` label means it waits behind a merge check when only one listener is registered.

The job does not run `npm ci`. `scripts/security-tools.sh` downloads three open-source scanners into this runner's tool cache (`_tool/crok-security`) and checks the checksum before it unpacks them:

| Tool | What it scans |
|---|---|
| Gitleaks 8.30.1 | the pull request commits, or the commits in a push |
| OSV-Scanner 2.7.1 | `package-lock.json` |
| Semgrep 1.185.0 | `src`, `server`, `scripts`, `packaging`, `infra`, and `ops` |

Semgrep is the Community Edition `semgrep scan` command with the TypeScript, JavaScript, React, Node, secrets, and OWASP Top Ten registry rulesets. Metrics are off. It does not log in and it does not upload a result. One process, `--jobs 1`, and `--max-memory 1500`, so the scan does not repeat the memory peak of a production build. The install needs Python 3.10 or newer and glibc 2.34 or newer (Debian 12 or Ubuntu 22.04). uv 0.13.8 installs that wheel into a virtualenv, because this image has Python and no pip. The virtualenv `bin` directory is on `PATH`, which is where the Semgrep launcher finds `pysemgrep`.

On a pull request, Semgrep scans only the files the pull request changed under those directories (git diff against the merge base). It scans everything on a push to main, on a manual run, when the changed-file list cannot be read, when more than 400 files changed, and when the scan itself changed (scripts/security-gate.mjs, scripts/security-tools.sh, .semgrepignore, or .github/security/). A pull request with no changed file under those directories skips Semgrep. Findings are still compared with the baseline per rule and file, so a smaller scan cannot add a finding. OSV-Scanner and Gitleaks run as before.

The job fails when a high or critical result is not already in `.github/security/baseline.json`, or when Gitleaks reports a credential that `.gitleaks.toml` does not already allow. Medium and low results are printed and do not fail the job. Scanner binaries come from GitHub releases. Rules come from `semgrep.dev`. The vulnerability database is `api.osv.dev`. No account and no paid service.

The Semgrep install is a few hundred megabytes in the tool cache after the first run. It can be deleted while the runner is idle.

CI is several jobs. Each working job does a clean checkout (no stored git credentials), refuses `DATABASE_URL` or a workspace `.env`, installs Node 22 from that runner's tool cache, and runs `npm ci --prefer-offline`. Playwright is installed as a devDependency and is told not to download browsers (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`); these jobs do not launch a browser. The job then deletes `node_modules`, `.output`, `.vercel`, and `dist`. `actions/checkout` also `git clean`s the workspace on the next run. A job does not depend on a dirty tree left by the previous one.

| Job | Command |
|---|---|
| Typecheck | `npm run typecheck` |
| Schema drift | the schema-drift test file, with the PGLite close hook |
| Tests (`1/3`, `2/3`, `3/3`) | `npm run test:app -- --shard N/3`, excluding schema drift so that file runs once |
| Production build | `npm run build` |
| `typecheck · test · build` | prints the four results and exits non-zero unless every one is `success` |

Schema drift is one test file. The three shards partition every other file in `npm run test:app`. Assignment is longest file first, using the durations in `scripts/test-shard-timings.json`. A file that is not listed uses `defaultMs` from that file. Before the shard runs, the process checks that the shard lists together contain every selected file once and exits 1 if one is missing or duplicated. To use more runners, change the `shard` list in the `tests` job of `.forgejo/workflows/ci.yml` to N entries from 1/N through N/N (for example four or six). Nothing else changes: test-app.mjs takes any N, and the aggregator waits on the whole matrix. Keep the timings fresh with `node scripts/refresh-test-timings.mjs --write` on an idle machine; it times every app test file alone and rewrites scripts/test-shard-timings.json. Nothing that CI ran before is dropped. A shard failure does not cancel the other shards. The aggregator still runs after a failure (a skipped required check would not go red) and does not run when a newer push has cancelled the workflow.

Node and npm tarballs are stored per runner install, under `RUNNER_TOOL_CACHE` (by default `<that install>/_work/_tool`). The npm directory is `_tool/crok-npm`. Typecheck writes its incremental program to `_tool/crok-tsc/tsbuildinfo` on that same per-runner tool cache (`tsc --incremental`). The script allows the compiler a 4 GB heap. The default cap is about 2 GB, and a full check on the deploy runner stops there. A local `npm run typecheck` with `RUNNER_TOOL_CACHE` unset uses `.cache/crok-tsc/tsbuildinfo` instead, and that directory is gitignored. This is not a GitHub Actions cache: the workflow token is `contents: read`, which cannot save `actions/cache`, and two jobs restoring one cache key race. Do not set `cache: npm` on `actions/setup-node`. Do not export a shared `RUNNER_TOOL_CACHE`, and do not point two listeners at the same `_work` directory. One listener runs one job, so its own cache is only written by one job at a time.

PGLite keeps the event loop alive after the last assertion. The test command closes those instances when the file ends, which is what used to hold each file for several extra seconds. Files then run together, up to 8 at a time. The worker count is the higher of `os.availableParallelism()` and the visible CPU count (`nproc`). Some LXC layouts report one available CPU while `nproc` is 4; using the higher number keeps the files from running one at a time. `CROK_TEST_CONCURRENCY` overrides it. On the runner, after Node is installed:

```bash
nproc
node -e 'const os=require("os"); console.log(os.availableParallelism(), os.cpus().length)'
```

If both numbers are 1, the container's CPU count is 1 and tests will be serial. Give the CT more cores. The cap is 8.

A push to a pull request cancels that PR's older in-progress CI. A push to `main` cancels the older in-progress main run as well. A manual run on any other ref does not cancel. Cancelling uses the pull request number, or `refs/heads/main` for a main push, not the commit, so the new run replaces the old one instead of starting a second group. Deploys and draft releases do not wait for every main commit's CI to finish. `deploy-self-host.yml` starts from a completed CI run and builds only when that run's conclusion is `success`, using that run's own SHA. A cancelled older run has conclusion `cancelled`, so it does not upload the `crok-deb` artifact and does not SSH. `release.yml` runs on a `v*` tag or a manual dispatch, not when CI on `main` finishes.

One `crok-ci` listener runs one job at a time. With only `crok-ci` registered, the jobs queue and the wall clock is the sum, including an `npm ci` per job. Extra listeners with the same label overlap the jobs. The working-job timeout is 30 minutes. The aggregator timeout is 10 minutes. The deploy gate timeout is 5 minutes.

## Second and third CI runner

CI is correct with the one listener above. Overlapping the jobs needs two more listeners that also match `[self-hosted, linux, crok-ci]`. GitHub adds `self-hosted` and `linux`; the custom label is only `crok-ci`.

Register them the same way as `crok-ci`: Forgejo repo `crok/CROK`, or the GitHub mirror `passive-aggressive-solutions/crok` (not an org runner). Suggested names: `crok-ci-2` and `crok-ci-3`. Each one needs its own directory, its own `_work`, its own systemd unit, and its own tool cache. Do not pass `--replace` against `crok-ci`. Do not add `crok-prod`, `crok-staging`, or `crok-staging-2`. Do not pass `--ephemeral`. Do not copy deploy SSH keys or `CROK_RELEASE_GPG_KEY`. There is still no `DATABASE_URL`. No new package, secret, or paid service.

The same user `runner-ci` can own all three, as long as the directories differ:

```bash
sudo -u runner-ci -H bash -c 'cd ~/actions-runner-2 && ./config.sh \
  --url https://github.com/passive-aggressive-solutions/crok \
  --token PASTE_A_NEW_REGISTRATION_TOKEN \
  --name crok-ci-2 \
  --labels crok-ci \
  --work /home/runner-ci/actions-runner-2/_work \
  --unattended'
```

Repeat for `actions-runner-3` / `crok-ci-3`. Install each unit from that directory (`./svc.sh install runner-ci && ./svc.sh start`). `systemctl` should show three `actions.runner.*crok-ci*` units. On the GitHub runners page, three Idle rows should carry `crok-ci` and none of them should carry `crok-prod`, `crok-staging`, or `crok-staging-2`.

Three jobs at once is three checkouts and three `node_modules` trees (about 2 GB each, deleted at the end) plus about 1 GB of npm cache per listener (kept). A typecheck, a Vite build, and a test shard together want more than the current CT's RAM if a deb build is also running on the deploy runner. The comfortable layout is one listener per container, each about 4 vCPU and 8 GB or more, same outbound HTTPS allow-list as the deploy container (`github.com`, `api.github.com`, `codeload.github.com`, `*.githubusercontent.com`, `registry.npmjs.org`, `nodejs.org`). Stacking all three listeners on the deploy container still runs the right commands, and it will be slower and can run the box out of memory. Do not share one runner directory between them to "save disk": concurrent `npm ci` against one cache and one `_work` will corrupt both.

Nothing in GitHub branch protection has to change. The required check string is the same. Fork pull request workflows stay off.

## Fork pull requests

This is a private repository. Leave **Run workflows from fork pull requests** off.

`ci.yml` also refuses to schedule the self-hosted jobs unless the event is not a pull request, or `github.event.pull_request.head.repo.full_name` equals `github.repository`. A skipped required check does not satisfy branch protection, so a fork PR cannot merge on the strength of a skip.

A workflow whose only job was skipped still finishes with conclusion `success`. The deploy gate therefore ignores a `workflow_run` whose head repository is not `passive-aggressive-solutions/crok`. That gate lives on the default branch, which a fork cannot edit.

Someone who can already push a branch in this repository can edit a workflow. Same-repo PRs run on `crok-ci`. They reach `crok-prod` only if the workflow file is changed to ask for that label. Keep push access to people who are allowed to ship. `runner-ci` has no SSH client config and no deploy secret on disk; GitHub injects deploy secrets only into the jobs that reference them, and those jobs run on the deploy runner.
