# crok-gpu-gateway

One Ollama owns node1's RTX 4090 (the GPU container `crokery`, 127.0.0.1:11435). llama-swap on
127.0.0.1:8080 can serve more model ids on that same card. Everything else talks to this
gateway on the GPU container `:11434`. `crok-gpu-receipt.py`, `crok-gpu-bid.py`, and `crok-gpu-push.sh` run on
node1 from systemd timers (`crok-gpu-receipt.timer`, `crok-gpu-bid.timer`, `crok-gpu.timer`). They do
not run on the GPU container.

| Lane | Who | Rule |
|---|---|---|
| interactive | AnythingLLM (loopback), token holders | forwarded immediately |
| batch | `crok-gpu-receipt`, `crok-gpu-bid` (token + `X-Priority: batch`, added on node1 by `crok-gpu-gateway-fwd` / `/b/<token>/`) | waits until no chat is in flight and none finished in the last `GATEWAY_IDLE_SECS` (20 s); one at a time; 429 after `GATEWAY_BATCH_MAX_WAIT` |

* `POST /lease` (Bearer token) → `200 {"lease": id, "ttl": 900}` when the lane is idle and `/run/lock/crok-gpu.lock` is free. The check holds that lock until the lease is recorded, so a grant cannot race a holder. If the lock is already held, the answer is `429` with the same busy sentence as `/gpu` (holder, elapsed, and an ETA only when one was written). Otherwise a busy lane is `429` + `Retry-After`.
  Workers should take a lease **before** claiming a job, send `X-Lease: <id>` on Ollama calls, then `DELETE /lease/<id>`.
* `GET /health` → lane counters.
* Model allowlist (`GATEWAY_ALLOWED_MODELS` plus `GATEWAY_LLAMASWAP_MODELS`). `GET /allowlist` is that merged list. The Models tab dropdown is this list, and a chat model is one an owner has turned on from it. `num_ctx` / `keep_alive` stripped on the way to Ollama so the one resident Ollama model never reloads or unloads,
  batch requests get fill-only defaults (`num_predict 3072, repeat_penalty 1.15, temperature 0.3`) which stop qwen3-vl looping on bid JSON.
* pull/delete/create/copy/push only from loopback. Every non-loopback request, including `/health`, needs a bearer token. `GATEWAY_TOKEN` is caller `default`. `LOCAL_AI_GATEWAY_TOKENS` adds one token per holder. The journal logs the caller name (`gateway auth ok caller=prod`) or `gateway auth rejected`. It does not log the token. A `/b/<token>/` path is written as `/b/*/`.
* Image jobs on the same card take `/run/lock/crok-gpu.lock` (mode `0660`, group `crok-gpu`; see `infra/gpu-image/README.md`). This gateway holds `/run/lock/crok-gpu.lock.chat` for the whole chat turn, so a queue of pictures yields instead of starting the next one. The holder writes `/run/lock/crok-gpu.lock.eta` with `chat`, `image`, or `vision`, the start time, and an `until` only when an ETA is known. A waiter sees that holder and the elapsed time. An empty eta file is `GPU busy`, not a picture. A cold model is `Loading <model>... (m:ss)`. Chat is not sent into a card that is already drawing.

## Card lock and the database lease

`/run/lock/crok-gpu.lock` is the mutex for the one 4090. The image service holds it for a picture. This gateway holds it for each Ollama call (chat, documents, helper, coder, bid, receipt). The node1 bid and receipt timers try that same file before they claim a job, and they still use `/tmp/crok-gpu-ollama.lock` so the two timers do not both claim. They do not hold the card lock across the call: this gateway takes it for the request.

`gpu_lease` (migration `0181`) is one row per database. Bid OCR, receipt OCR, app Ollama, and image jobs take it. The shop screen reads the purpose (`waiting for GPU (busy with …)`). A dead holder is reclaimed when `expires_at` passes. Prod and staging each have their own row, so the file lock is what keeps those two desks off the card together. The in-memory `POST /lease` on this gateway also requires the card file lock to be free. Workers still take it before a claim so a bid is not marked in progress during chat or while a picture holds the card.

## Model lineup (measured 2026-10-11)

`qwen3-vl:30b-a3b-instruct` (Q4_K_M) handles chat, agents, receipts (vision) and bids. 16k context × 2 parallel slots,
q8_0 KV, flash attention: **18.4 GiB model / 20.7 GiB on the card**, ~3.7 GiB free. `my-embedder` (AnythingLLM) runs on CPU.
Frigate (the camera container) uses no VRAM (CPU detector).

## llama-swap on the same card

Ollama and llama-swap do not yield the 4090 to each other. Before a request runs on one, the gateway unloads the other. Ollama unload is `keep_alive: 0` for each model in `/api/ps`. llama-swap unload is `GET /unload` (and `POST /api/models/unload` if that route is missing). The unload and the load that follows hold `/run/lock/crok-gpu.lock`, the same card lock as a chat turn, and a load in progress keeps `POST /lease` from starting. Two loads do not overlap.

CROK still speaks Ollama `/api/chat`. For an id in `GATEWAY_LLAMASWAP_MODELS` the gateway calls llama-swap `POST /v1/chat/completions` and translates the answer, including a streamed reply, back to Ollama NDJSON (`eval_count` and `eval_duration` included). `tools` and `tool_choice` are forwarded. A reply's `tool_calls` come back as Ollama `message.tool_calls`, with `arguments` as an object; streamed argument pieces are joined first. Assistant `tool_calls` and `tool` replies in the history go upstream in OpenAI shape. An OpenAI `image_url` part inside an Ollama message is kept as a picture. llama-server needs `--jinja` for tools.

`GATEWAY_LLAMASWAP_CAPS` is the real capability list per llama-swap id, for example `qwen4-vision=vision+video+tools+thinking,qwen4-code=tools+thinking`. Words are `vision`, `video`, `tools`, and `thinking`; an empty list (`id=`) is completion only. A listed id is labelled and gated from that list, not from the name rule (`vl`, `vision`, `llava`) or `GATEWAY_VISION_MODELS`. Ids that are not listed keep the name rule. A bare llama-swap id is listed as `name:latest`. The id sent upstream has no `:latest` tag.

A llama-swap model that is not already loaded stays on that one chat request. The reply is NDJSON and includes `loading model` and `waiting for GPU` lines while the weights load or the card lock is taken, then the answer. A second chat during that load gets `503` and does not start another load. A different model asked in the meantime gets `A model is loading on the GPU. Try again shortly.` If the load does not finish inside `GATEWAY_LOAD_TIMEOUT` (600 seconds), that same request ends with `The model did not finish loading.` The app's `CROK_AI_TIMEOUT_MS` defaults to 900000 (180 seconds of lock wait, 600 seconds of load, and 120 seconds of headroom) so it does not abort the request and try again. CROK does not send the message a second time. The person uses Retry after a real failure.

Auth, TLS, the batch lease, the usage log, per-shop enable, and the daily caps are unchanged. No migration.

### What to run on the GPU container

Copy `infra/gpu-gateway/gateway.py` to `/opt/crok-gpu-gateway/gateway.py` (mode `0644`). Add these lines to `/etc/crok-gpu-gateway.env` (mode `600`). Leave `GATEWAY_TOKEN` as it is. Leave `GATEWAY_ALLOWED_MODELS` as the Ollama ids already there.

```
GATEWAY_LLAMASWAP_URL=http://127.0.0.1:8080
GATEWAY_LLAMASWAP_MODELS=glm-4.5-air-q4,gpt-oss-120b-mxfp4,qwen3-coder-30b-q4,qwen3-coder-30b-q5,qwen3-coder-480b-udq2
```

Optional knobs, same file:

```
GATEWAY_UNLOAD_TIMEOUT=60
GATEWAY_LOAD_TIMEOUT=600
GATEWAY_SLOW_MODELS=
GATEWAY_STREAM_TIMEOUT=3600
GATEWAY_STREAM_KEEPALIVE=15
GATEWAY_CODER_LOCK_WAIT=3600
GATEWAY_VIDEO_MAX_BODY=268435456
GATEWAY_VISION_MODELS=qwen4-vision
```

`GATEWAY_VIDEO_MAX_BODY` is the cap for a chat body that carries `video_url` or `input_video`. Unset means 256MB. Other bodies stay at 64MB. A value may be a byte count or use a `k`, `m`, or `g` suffix. `GATEWAY_VISION_MODELS` is an extra allowlist, same shape as `GATEWAY_SLOW_MODELS`. A model whose id already matches the image rule (`vl`, `vision`, or `llava`) may receive video without being listed. Other models get `400` and `This model does not accept video. Pick a vision model.` A clip that is not MP4, WebM, MOV, or MKV gets `415`. The priority lanes and the card lock are unchanged. Add the llama-swap id to `GATEWAY_LLAMASWAP_MODELS` when that server actually has the model. No migration.

`GATEWAY_STREAM_TIMEOUT` is how long a stream may sit with no bytes from llama-swap before the gateway closes it. Unset means 3600 seconds. The value is clamped between 60 and 21600. `GATEWAY_STREAM_KEEPALIVE` is how often the gateway writes a keep-alive while that upstream is quiet. Unset means 15 seconds. `0` turns the keep-alives off and the socket wait is the stream timeout. On `/v1` the keep-alive is an SSE comment, `: ping`, which an OpenAI client ignores. On `/api/chat` it is an Ollama chunk `{"message":{"role":"assistant","content":""},"done":false}` plus the model id. On `/api/generate` it is `{"response":"","done":false}` plus the model id. litellm's `ollama_chat` parser indexes `message`, `done`, and `model`, so a `{"status":"keep-alive"}` object is not used. TCP keep-alive is on for the client socket and the upstream socket. Aider stays on `ollama_chat` and `OLLAMA_API_BASE`. Moving it to `/v1` would only hide a bad chunk from Aider. The chunk has to be valid for every Ollama client.

The `coder` caller waits up to `GATEWAY_CODER_LOCK_WAIT` (unset means 3600 seconds) for the card. Other callers still wait `CROK_GPU_LOCK_WAIT` (180 seconds) and then get 429 with `Retry-After`. A context-length failure from llama-swap is returned as 400 with `The prompt is longer than this model's context window.` Other llama-swap 400s stay 400. A 5xx stays 502. An unclean TLS close is one journal line, `client closed the stream`, and is not a traceback.

`POST /api/show` for a llama-swap id is answered here, with `model_info.llama.context_length`. Unset models use 65536. `GATEWAY_LLAMASWAP_CONTEXT=glm-4.5-air-q4=65536` overrides one id. That number has to match `llama-server --ctx-size`.

Then restart the gateway and confirm it is up. The journal line should contain `llama=on`, `stream=3600s`, `video=256MB` (or the configured cap), the merged allow list, and `callers=` with the configured names. It does not print the token.

### llama-swap on the GPU container

The gateway cannot raise llama-server's own read/write timeout. Merge `infra/gpu-gateway/llama-swap.config.example.yaml` into the live llama-swap config (the file that unit already loads). For each coder model set `disableKeepAlives: true`, `timeouts.responseHeader: 0`, and a `cmd` that includes `--ctx-size 65536 --timeout 3600 --sse-ping-interval 15`. Restart llama-swap after the gateway. A Heavy model that is partly in RAM needs that `--timeout`; the server default cuts a silent prefill.

## One token per holder

`GATEWAY_TOKEN` is caller `default`. A gateway file that only sets that variable behaves as before, and the process still refuses to start when no token is configured. An empty or whitespace token is refused. `LOCAL_AI_GATEWAY_TOKEN` on this same process is that same caller. If both are set, they must be the same value.

`LOCAL_AI_GATEWAY_TOKENS` is comma-separated `name=token` pairs:

```
LOCAL_AI_GATEWAY_TOKENS=prod=<prod token>,staging=<staging token>,coder=<coder token>
```

`prod` is the production app. `staging` is the staging app. `coder` is the coder runner. Production and staging each keep their own `LOCAL_AI_GATEWAY_TOKEN`. The coder runner keeps `OLLAMA_GATEWAY_TOKEN`. The app client does not change. A token must not contain a comma or whitespace. The pair splits on the first `=`, so `=` inside the token is kept. Caller names start with a letter and then use letters, digits, `.`, `_`, or `-`. Two callers cannot share one token, and a name cannot be repeated. A malformed pair refuses startup. The message names the problem and does not include the token.

Compare is sha256 of the presented bearer against the stored digest, with `hmac.compare_digest` on those equal-length digests. Every configured digest is checked.

Rotation, one holder at a time:

1. Add the new token under a new name (for example `prod-next`) beside the current pair, or beside `GATEWAY_TOKEN`. Restart the gateway. Both values work. The startup line lists the caller names.
2. Switch that holder to the new value and restart the holder.
3. Remove the old pair, or remove `GATEWAY_TOKEN` when that was the old value. Restart the gateway. The old value then gets `gateway auth rejected`.

Copy `gateway.py` to `/opt/crok-gpu-gateway/gateway.py` and restart `crok-gpu-gateway` to pick this up. No migration.

Video input uses that same copy. On the GPU container, after the file is in place:

```
# optional, in /etc/crok-gpu-gateway.env (mode 600)
# GATEWAY_VIDEO_MAX_BODY=268435456
# GATEWAY_VISION_MODELS=qwen4-vision
systemctl restart crok-gpu-gateway
systemctl is-active crok-gpu-gateway
journalctl -u crok-gpu-gateway -n 20 --no-pager
```

The startup line includes `video=256MB` (or the configured cap). It does not print a token. A vision model id has to be on `GATEWAY_LLAMASWAP_MODELS` or `GATEWAY_ALLOWED_MODELS` as well, or the allowlist still refuses it.

```
systemctl restart crok-gpu-gateway
systemctl is-active crok-gpu-gateway
journalctl -u crok-gpu-gateway -n 20 --no-pager
```

In CROK, an owner opens Local AI → Models and turns a listed model on. It then appears in the Chat model dropdown. Until that, the id is on the gateway and off for the shop.

## Studio (images and short video)

ComfyUI stays stopped. The only sanctioned run is `/usr/local/bin/comfy-job`, and that binary is root because it starts and stops `comfyui.service`. The gateway is a DynamicUser. It does not get root, sudo, or a polkit rule.

`comfy-runner.py` is the root process. The gateway writes a job spec (model key and checked fields, never a workflow from the shop) into `/var/spool/crok-comfy/queue`. The runner loads an allowlisted template from `/etc/crok-comfy/workflows`, fills the node ids, calls comfy-job with `--label` and `--eta`, and writes a result JSON. It takes the last path in `outputs`. A traceback or any stdout that is not one JSON line is `Failed: workflow rejected`; stderr stays in the journal. The runner's own deadline covers the lock wait and the run. Past that it stops comfy-job and records `Failed: GPU stayed busy`.

A chat does not fail with GPU busy while that render holds the card. It waits, and the line is `Waiting for the GPU (video render running)` (or `image`) with the elapsed time and the ETA from `--eta`. The render is not stopped to let the chat in. The next studio job waits until that chat has finished.

There is no percent. The screen says Queued, Waiting for GPU, Rendering, Saving, Done, or Failed, plus the elapsed time and the typical ETA while it is rendering. After CROK has stored the file in My Files (AI Studio) and the size and hash match, it asks the runner to delete that one file under `/srv/llm/comfyui/output`. Nothing expires on a timer.

`GATEWAY_STUDIO_UNLOAD=1` frees the card before each render. The gateway takes the card lock, unloads every Ollama model (`keep_alive: 0`) and llama-swap (`/unload`), then releases the lock for comfy-job. Until comfy-runner reports `rendering` (at most 120 seconds), a chat waits instead of taking the card and loading a model again. A failed unload fails the job with the unload error. The startup line says `studio=spool+unload`. Unset keeps the old behaviour, where comfy-job must free the card itself.

No gateway unload is needed before a render: comfy-job itself unloads Ollama and llama-swap first (llm-ollama-unload, then `POST :8080/api/models/unload`). The chat model reloads on the next chat (about 15 seconds).

`GATEWAY_COMFY_JOB_FAKE=1` is the in-process runner for tests. The gateway does not run a command from the environment, and it does not run `comfy-job`.

### What to run on the GPU container

The workflow graphs are already on the host under `/root/mrb-comfy-20261209/workflows/`. Copy those files, not a new graph. Names the runner expects: `ti2v5b.json`, `a14b_t2v.json`, `a14b_i2v.json`, `zimage.json`, `ming_t2i.json`, `rife.json`, `seedvr2_upscale.json`.

```
groupadd --system crok-comfy || true
mkdir -p /var/spool/crok-comfy/queue /var/spool/crok-comfy/running /var/spool/crok-comfy/done
chown root:crok-comfy /var/spool/crok-comfy /var/spool/crok-comfy/queue /var/spool/crok-comfy/running /var/spool/crok-comfy/done
chmod 2770 /var/spool/crok-comfy /var/spool/crok-comfy/queue /var/spool/crok-comfy/running /var/spool/crok-comfy/done
mkdir -p /etc/crok-comfy/workflows
# copy the seven JSON graphs from /root/mrb-comfy-20261209/workflows/ into /etc/crok-comfy/workflows/
chown -R root:root /etc/crok-comfy
chmod 755 /etc/crok-comfy /etc/crok-comfy/workflows
chmod 644 /etc/crok-comfy/workflows/*.json
install -m 0644 infra/gpu-gateway/gateway.py /opt/crok-gpu-gateway/gateway.py
install -m 0644 infra/gpu-gateway/comfy-runner.py /opt/crok-gpu-gateway/comfy-runner.py
install -m 0644 infra/gpu-gateway/comfy-runner.service /etc/systemd/system/comfy-runner.service
mkdir -p /etc/systemd/system/crok-gpu-gateway.service.d
install -m 0644 infra/gpu-gateway/crok-gpu-gateway.service.d/studio-spool.conf /etc/systemd/system/crok-gpu-gateway.service.d/studio-spool.conf
# /etc/crok-gpu-gateway.env (mode 600). Do not print the file.
# GATEWAY_COMFY_SPOOL=/var/spool/crok-comfy
systemctl daemon-reload
systemctl enable --now comfy-runner
systemctl restart crok-gpu-gateway
systemctl is-active comfy-runner crok-gpu-gateway
journalctl -u crok-gpu-gateway -n 20 --no-pager
```

The gateway startup line includes `studio=spool`. It does not print a token or the comfy command. `comfyui.service` stays disabled; comfy-job starts it per job.

Ming-Image-0.2-Design is the Design image model (1024², 12 steps, about 20 s). SeedVR2 is the Upscale checkbox on a still (1024 to 2048, about 26 s). Smooth motion is RIFE on a video. Whisper is not a studio workflow.

## Files on the GPU container

| File | Purpose |
|---|---|
| `/opt/crok-gpu-gateway/gateway.py` | this service (stdlib only) |
| `/etc/systemd/system/crok-gpu-gateway.service` | `Restart=always`, DynamicUser |
| `/etc/crok-gpu-gateway.env` (600) | token, allowlist, idle window — see `crok-gpu-gateway.env.example` |
| `/etc/systemd/system/ollama.service.d/zz-crok-gpu-share.conf` | `ollama-override.conf` |
| `/etc/nftables.d/crok-lockdown.nft` + `crok-lockdown.service` | LAN lockdown |

node1 host: `crok-gpu-{receipt,bid}.service.d/override.conf` (`host-worker-override.conf`) and `/etc/crok-gpu-gateway-client.env` (600).

The worker scripts send no auth header, so node1 runs `crok-gpu-gateway-fwd` (`/usr/local/bin/crok-gpu-gateway-fwd.py`, unit `crok-gpu-gateway-fwd.service`):
it listens on 127.0.0.1:11436 only and forwards to the gateway with `Authorization: Bearer $GPU_GATEWAY_TOKEN` and `X-Priority: batch`.
The token stays out of URLs, so it can't leak into worker error messages that get posted to CROK.

## Rollback

```sh
# workers back to host Ollama (still installed, idle)
rm /etc/systemd/system/crok-gpu-{receipt,bid}.service.d/override.conf && systemctl daemon-reload
# the GPU container: gateway off, Ollama back on 0.0.0.0:5555
pct exec 101 -- systemctl disable --now crok-gpu-gateway crok-lockdown
pct exec 101 -- rm /etc/systemd/system/ollama.service.d/zz-crok-gpu-share.conf
pct exec 101 -- bash -c 'systemctl daemon-reload && systemctl restart ollama && systemctl enable --now caddy'
# AnythingLLM .env / qdrant: restore /root/backups/gpu-share-2026-10-11/anythingllm.env, then
#   docker rm -f anythingllm-qdrant && docker rename anythingllm-qdrant-pre-lockdown anythingllm-qdrant && docker start anythingllm-qdrant && docker restart anythingllm
# whole CT: pct rollback 101 pre-gpu-share-2026-10-11
```

## No unauthenticated listeners (the owner's rule)

* Gateway: every non-loopback request (including `/health`) needs `Authorization: Bearer <token>` (or `/b/<token>/`). There is no host allowlist bypass any more (`GATEWAY_BATCH_HOSTS` removed).
* node1 workers: `OLLAMA_URL=http://127.0.0.1:11436` → `crok-gpu-gateway-fwd` adds the token (loopback only; refuses other binds).
* AnythingLLM (host network) has no bind-address setting, so `/root/docker-compose.yml` mounts `anythingllm-bind-localhost.cjs` at `/opt/crok/bind-localhost.cjs` and sets `NODE_OPTIONS=--require /opt/crok/bind-localhost.cjs`. Server :3001 and collector :8888 then listen on 127.0.0.1; cloudflared (same CT) still reaches `localhost:3001`.
* Qdrant: published on 127.0.0.1 only and started with `--env-file /etc/crok-qdrant.env` (600, `QDRANT__SERVICE__API_KEY`); AnythingLLM's `.env` (600, uid 1000) carries the same value as `QDRANT_API_KEY`.

Rollback of this hardening:

```
# node1: workers straight to gateway again (also needs GATEWAY_BATCH_HOSTS back, or PR #20)
cp /root/backups/gpu-share-2026-10-11/crok-gpu-gateway-client.env.pre-fwd /etc/crok-gpu-gateway-client.env
systemctl disable --now crok-gpu-gateway-fwd
# the GPU container
cp /root/backups/gpu-share-2026-10-11/gateway.py.pre-tokenonly /opt/crok-gpu-gateway/gateway.py
cp /root/backups/gpu-share-2026-10-11/crok-gpu-gateway.env.pre-tokenonly /etc/crok-gpu-gateway.env
systemctl restart crok-gpu-gateway
cp /root/backups/gpu-share-2026-10-11/docker-compose.yml.pre-bind /root/docker-compose.yml && (cd /root && docker compose up -d)
# Qdrant without key: docker rm -f anythingllm-qdrant && docker rename anythingllm-qdrant-pre-apikey anythingllm-qdrant && docker start anythingllm-qdrant
# then restore anythingllm.env.pre-qdrantkey and restart anythingllm
```

## TLS between node1 and the gateway

The token used to cross the LAN in plain HTTP (forwarder → gateway). Now:

* the GPU container: a private CA in `/root/crok-gpu-ca/` (700; `ca.key` never leaves it) signs `/etc/crok-gpu-gateway/tls.{crt,key}`
  (SAN `IP:192.0.2.31`, `DNS:crokery`). The unit hands them to the DynamicUser with `LoadCredential=`.
* Gateway: plain HTTP on `127.0.0.1:11434` only (AnythingLLM), TLS 1.2+ on `0.0.0.0:11443` for the LAN.
* nftables: 11443 from 192.0.2.0/24 only; 11434 is no longer reachable from the LAN.
* node1: `/etc/crok-gpu-gateway/ca.crt` (public CA cert). `crok-gpu-gateway-fwd` uses `FWD_UPSTREAM=https://192.0.2.31:11443` and
  trusts **only** that CA (no system store), checks the IP SAN, and refuses plain http unless `FWD_ALLOW_PLAINTEXT=1`.
  Workers are unchanged: `OLLAMA_URL` and `GPU_GATEWAY_URL` both point at `http://127.0.0.1:11436`.
* Renew before the server cert expires (see `openssl x509 -enddate -noout -in /etc/crok-gpu-gateway/tls.crt`): re-sign with the same CA, restart `crok-gpu-gateway`; node1 needs no change.

Rollback of TLS (back to plain HTTP on the LAN, token in clear):

```
# the GPU container
sed -i 's/^GATEWAY_LISTEN=.*/GATEWAY_LISTEN=0.0.0.0:11434/' /etc/crok-gpu-gateway.env && systemctl restart crok-gpu-gateway
cp /root/backups/gpu-share-2026-10-11/crok-lockdown.nft.pre-tls /etc/nftables.d/crok-lockdown.nft && systemctl restart crok-lockdown
# node1
mkdir -p /etc/systemd/system/crok-gpu-gateway-fwd.service.d && printf '[Service]\nEnvironment=FWD_UPSTREAM=http://192.0.2.31:11434\nEnvironment=FWD_ALLOW_PLAINTEXT=1\n' > /etc/systemd/system/crok-gpu-gateway-fwd.service.d/rollback.conf
systemctl daemon-reload && systemctl restart crok-gpu-gateway-fwd
```
