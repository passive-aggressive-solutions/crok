# Local images on the GPU container

One drawing at a time on the same RTX 4090 that runs Ollama (`qwen3-vl:30b-a3b-instruct`).
CROK is the only client. The weights never download at request time.

A host that already runs `crok-image` follows [Migrate an existing GPU container install](#migrate-an-existing-gpu-container-install). Run that list before installing this unit on the current tree. The numbered sections below are a fresh install.

## What to install

A small gateway (`gateway.py`, Python standard library) in front of a one-shot
[diffusers](https://github.com/huggingface/diffusers) worker. ComfyUI is the usual
drawing UI, and its default port is open. This host already refuses an open port.
The worker process exits when the picture is done, which is what gives the card
back to chat.

**Model: SDXL base 1.0** (`stabilityai/stable-diffusion-xl-base-1.0`).

| | |
|---|---|
| License | CreativeML OpenRAIL++-M. Commercial use is allowed, with the use restrictions in that license. |
| File | `sd_xl_base_1.0.safetensors` |
| SHA256 | `31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b` |
| Size | 6,938,078,334 bytes (about 6.5 GiB) |
| VRAM | about 8–10 GiB after the chat model is unloaded |

**Do not install FLUX.1-dev.** Its license is non-commercial. The gateway refuses any model id or filename that contains `flux` and `dev`.

**FLUX.1 schnell** (Apache 2.0) is the other commercial model the shop can enable later. The official bf16 file is about 23.8 GiB of weights and does not fit on this 24 GiB card together with activations. Leave `flux-schnell` out of `IMAGE_ALLOWED_MODELS` unless a fitting schnell file has been checked and named `flux1-schnell.safetensors`.

## VRAM

Measured chat resident size is already in the GPU gateway notes (2026-10-11):

| What is on the card | VRAM |
|---|---|
| RTX 4090 | 24 GiB |
| `qwen3-vl:30b-a3b-instruct` Q4_K_M, loaded for chat | 20.7 GiB |
| Free while chat is loaded | about 3.3 GiB |

Nothing that draws a picture fits in that 3.3 GiB. The image job waits until chat is idle, takes `/run/lock/crok-gpu.lock`, tells Ollama on `127.0.0.1:11435` to unload (`keep_alive: 0` — the chat gateway strips that field, so this call does not go through it), draws one picture, and exits. The same file is the card mutex for the Ollama gateway and for the node1 bid and receipt timers. The shop database has a separate `gpu_lease` row (one per database) so the screen can say what the card is busy with. See `infra/gpu-gateway/README.md`. Between pictures it leaves the card free. A chat that is waiting holds `/run/lock/crok-gpu.lock.chat` and the next picture does not start until that chat turn finishes, so a queue of images cannot keep the card. The person waiting sees "GPU busy making an image, about N s" (N is the seconds left on the picture). That is a wait, and chat tries again. It is not a failed chat.

SDXL peak is about 8–10 GiB. That fits once the 20.7 GiB chat model is gone.

## Disk

LXC 101 rootfs is 500G.

| Used | What happens |
|---|---|
| 70% | The install script prints a warning. Do not add a second weight. |
| 90%, or not enough free space for the file plus 2 GiB | The install script stops. The running gateway also refuses a new job. |

SDXL plus the torch virtualenv is about 15 GiB. On the GPU container the root filesystem is at 75% used. That is past the 70% warning and short of the 90% stop, so go ahead with this weight and do not add a second one. Check `df -h /` before copying the file.

## 1. Accounts and the shared lock

On the GPU container, as root:

```sh
getent group crok-gpu >/dev/null || groupadd --system crok-gpu
id crok-image >/dev/null 2>&1 || useradd --system --home /var/lib/crok-image --create-home --shell /usr/sbin/nologin crok-image
usermod -aG render,video,crok-gpu crok-image || usermod -aG video,crok-gpu crok-image
install -d -o root -g root -m 0755 /opt/crok-image /var/lib/crok-image/models
install -d -o crok-image -g crok-image -m 0750 /var/lib/crok-image /var/lib/crok-image/cache /var/lib/crok-image/output
install -m 0644 crok-gpu-lock.conf /etc/tmpfiles.d/crok-gpu-lock.conf
systemd-tmpfiles --create /etc/tmpfiles.d/crok-gpu-lock.conf
ls -l /run/lock/crok-gpu.lock /run/lock/crok-gpu.lock.chat /run/lock/crok-gpu.lock.eta
```

`/opt/crok-image` is code. It stays `root:root`. `crok-image` can read and run it and cannot write it. The weight file and the SDXL config under `/var/lib/crok-image/models` are the same: root-owned, mode `0644`. The only directories `crok-image` can write are `/var/lib/crok-image/cache` and `/var/lib/crok-image/output`. Do not `chown` the code or the models to the service user.

The lock files are mode `0660`, group `crok-gpu`. The chat unit's `SupplementaryGroups=crok-gpu` puts the dynamic user in that group. Do not chmod them `0666`.

Copy `gateway.py`, `worker.py`, `requirements.txt`, `fetch-sdxl-config.sh`, `install-model.sh`, and `install-sdxl-config.sh` to `/opt/crok-image/`. Mode `0644` for the Python files and `0755` for the shell scripts. Owner `root:root`.

Update the already-installed chat gateway so it waits on the same lock. In
`/etc/systemd/system/crok-gpu-gateway.service` add:

```
Environment=CROK_GPU_LOCK=/run/lock/crok-gpu.lock
Environment=CROK_GPU_LOCK_WAIT=180
SupplementaryGroups=crok-gpu
ReadWritePaths=-/run/lock/crok-gpu.lock -/run/lock/crok-gpu.lock.chat -/run/lock/crok-gpu.lock.eta
```

Then `systemctl daemon-reload && systemctl restart crok-gpu-gateway`. Chat keeps working if the lock file is missing. Once the file exists, a drawing holds it. Chat holds the `.chat` file for its own turn, so the next picture waits. If the wait runs out, the reply is "GPU busy making an image, about N s". Chat shows that and tries again. A receipt or bid that is already claimed does the same, and if the card is still busy the job goes back on the queue in its old place instead of failing with a raw 429. The lock itself is unchanged: the picture holds it exclusively, chat holds the shared `.chat` flag, and a caller waits up to `CROK_GPU_LOCK_WAIT` (180 seconds) before that reply.

## 2. Copy the code and the virtualenv

the GPU container does have a default route, via `192.0.2.1`. nftables should still restrict egress. The route is not a reason to let the image service open outbound connections. Build the virtualenv from a machine that can reach the internet, or from a recorded wheel mirror, then copy it in. Do not `pip install` from the image service at request time.

```sh
python3 -m venv /opt/crok-image/venv
/opt/crok-image/venv/bin/pip install --upgrade pip
/opt/crok-image/venv/bin/pip install torch --index-url https://download.pytorch.org/whl/cu124
/opt/crok-image/venv/bin/pip install -r /opt/crok-image/requirements.txt
chown -R root:root /opt/crok-image
find /opt/crok-image -type d -exec chmod 0755 {} +
find /opt/crok-image -type f -exec chmod 0644 {} +
find /opt/crok-image/venv/bin -type f -exec chmod 0755 {} +
chmod 0755 /opt/crok-image/fetch-sdxl-config.sh /opt/crok-image/install-model.sh /opt/crok-image/install-sdxl-config.sh
```

`chown` does not change the mode. A top directory that is `0750` stays `0750`, and `crok-image` cannot enter a `root:root` directory at that mode. Directories are `0755`. Files are `0644`. Programs under `venv/bin` are `0755`, and that `find` skips symlinks, so it does not chmod the system Python they point at. The shell scripts stay executable. Leave the tree `root:root`. The service user can read and execute it. It cannot change the code or the virtualenv.

Writable paths are only `/var/lib/crok-image/cache` and `/var/lib/crok-image/output`. The unit lists them in `ReadWritePaths` with a `-` prefix. Create both directories before the first start (section 1 does). The prefix lets the unit come up when a directory is not there yet. It does not create the directory, and the process still cannot write a path the prefix skipped.

If torch is installed from this requirements file it may be the CPU build. Install torch from the CUDA index first, and do not reinstall it afterwards.

## 3. Download SDXL somewhere that has internet

On a machine that is allowed to fetch, not on the GPU container:

```sh
curl -L --fail -o sd_xl_base_1.0.safetensors \
  https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors
sha256sum -c SHA256SUMS
```

`SHA256SUMS` is the one next to this file. `sha256sum -c` must print `OK`. If it does not, delete the file.

`from_single_file` also needs the small diffusers config (tokenizer files and `config.json` files, not the weights). Fetch that here too, on this machine, not on the GPU container:

```sh
sh fetch-sdxl-config.sh ./sdxl-config
```

That script downloads only the text and JSON files named by `worker.py --list-config`. It refuses a weight file. Copy `sdxl-config/` onto the Proxmox host with the safetensors file.

Copy the weight onto the Proxmox host and into the container:

```sh
tar -C sdxl-config -czf sdxl-config.tar.gz .
pct push 101 sd_xl_base_1.0.safetensors /tmp/sd_xl_base_1.0.safetensors
pct push 101 sdxl-config.tar.gz /tmp/sdxl-config.tar.gz
pct exec 101 -- mkdir -p /tmp/sdxl-config
pct exec 101 -- tar -C /tmp/sdxl-config -xzf /tmp/sdxl-config.tar.gz
pct exec 101 -- sha256sum /tmp/sd_xl_base_1.0.safetensors
```

The digest on the GPU container must still be `31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b`.

## 4. Install the weight

```sh
pct exec 101 -- sh /opt/crok-image/install-model.sh /tmp/sd_xl_base_1.0.safetensors
pct exec 101 -- sh /opt/crok-image/install-sdxl-config.sh /tmp/sdxl-config
pct exec 101 -- rm -rf /tmp/sd_xl_base_1.0.safetensors /tmp/sdxl-config /tmp/sdxl-config.tar.gz
```

The weight script stops at 90% full, warns at 70%, checks the checksum and the byte size, and refuses a name that contains `dev`. Both install scripts write as `root:root`. The config script does not use the network. If a config file is missing it stops and says `from_single_file` will not fetch it.

## 5. Token, TLS, and the firewall

Mint a secret that is not the Ollama gateway token:

```sh
openssl rand -hex 32
```

Put it in `/etc/crok-image.env` (copy `crok-image.env.example`), mode `600`, owner root.

Sign a server certificate with the same private CA the chat gateway already uses (`/root/crok-gpu-ca/`). SAN `IP:192.0.2.31` and `DNS:crokery`. Write the cert and key to `/etc/crok-image/tls.crt` and `tls.key`. The key stays mode `640`, group `crok-image`. The CA key does not leave `/root/crok-gpu-ca/`.

Plain HTTP listens on `127.0.0.1:11444` only. TLS listens on `0.0.0.0:11445`. Every request that is not from loopback needs `Authorization: Bearer <token>`, including `/health`. `/api/pull` and `/api/delete` answer 403 from loopback too.

Edit `/etc/nftables.d/crok-lockdown.nft` so it matches `crok-lockdown.nft` in this repo. Port 11445 is accepted only from the CROK app hosts, `192.0.2.32` (prod the app container) and `192.0.2.34` (staging the staging container). Port 11444 and 11445 stay in the drop set, so every other address is dropped. Then `systemctl restart crok-lockdown`.

```sh
install -m 0644 crok-image.service /etc/systemd/system/crok-image.service
systemctl daemon-reload
systemctl enable --now crok-image
curl -sS http://127.0.0.1:11444/health
# from any other host, with no token, https://192.0.2.31:11445/health is 401
/opt/crok-image/venv/bin/python /opt/crok-image/gateway.py --check-weights
```

`--check-weights` hashes the installed file and prints the disk percentage. It does not load the model.

## Migrate an existing GPU container install

Run this on the GPU container as root when `crok-image` is already installed. The list is safe to run again. A second run leaves the first backup in place, creates directories that already exist, and writes the same owners and modes.

Before step 1, put `crok-image.service` from this repo at `/root/crok-image.service.new`. The live unit stays in place until step 6.

After the backup, copy `worker.py`, `gateway.py`, `fetch-sdxl-config.sh`, `install-model.sh`, and `install-sdxl-config.sh` into `/opt/crok-image/`. Step 4 sets their owner and mode.

If `/var/lib/crok-image/models/sdxl-config/model_index.json` is not already there, put the directory from `fetch-sdxl-config.sh` at `/tmp/sdxl-config` before step 3. Fetch that directory on a machine that can reach the internet. the GPU container does not fetch it.

This draws one picture in step 9 and unloads the chat model until that picture exits.

### 1. Back up

```sh
stamp=/root/crok-image-migrate
if [ ! -d "$stamp" ]; then
  install -d -o root -g root -m 0700 "$stamp"
  cp -a /etc/crok-image.env "$stamp/crok-image.env"
  if [ -f /etc/systemd/system/crok-image.service ]; then
    cp -a /etc/systemd/system/crok-image.service "$stamp/crok-image.service"
  fi
  {
    stat -c '%a %U:%G %n' /opt/crok-image /var/lib/crok-image /var/lib/crok-image/models \
      /var/lib/crok-image/models/sd_xl_base_1.0.safetensors 2>/dev/null || true
    find /opt/crok-image /var/lib/crok-image/models -printf '%m %u:%g %p\n' 2>/dev/null || true
  } > "$stamp/modes.txt"
  echo "backed up to $stamp"
else
  echo "backup already exists at $stamp"
fi
```

The backup holds the env file (mode `0600`, including the token), the previous unit, and the owner and mode of the code tree and the weights. It does not copy the weight file.

### 2. Create the directories

`/var/lib/crok-image/cache` and `/var/lib/crok-image/output` are the only paths the service can write. The unit prefixes them with `-`, so a missing path no longer fails the mount namespace. Create them anyway. A skipped path stays read-only.

```sh
install -d -o root -g root -m 0755 /opt/crok-image /var/lib/crok-image/models
install -d -o crok-image -g crok-image -m 0750 \
  /var/lib/crok-image /var/lib/crok-image/cache /var/lib/crok-image/output
```

### 3. Install the config

`SDXL_CONFIG` is `/var/lib/crok-image/models/sdxl-config`. The worker exits with a clear message when that directory is missing or incomplete. It does not download the files.

```sh
if [ -d /tmp/sdxl-config ]; then
  sh /opt/crok-image/install-sdxl-config.sh /tmp/sdxl-config
elif [ ! -s /var/lib/crok-image/models/sdxl-config/model_index.json ]; then
  echo "SDXL_CONFIG is not installed. Copy the fetch-sdxl-config.sh directory to /tmp/sdxl-config and run this step again." >&2
  exit 1
else
  echo "SDXL config is already on disk. Step 4 sets its owner and mode."
fi
```

### 4. Fix ownership and modes

`chown -R root:root /opt/crok-image` leaves a `0750` top directory at `0750`. `crok-image` then cannot read the code. The weight file on a current install is owned by `crok-image`. This step makes the weight `root:root` mode `0644`, and `/var/lib/crok-image/models` mode `0755`. The service user can read the file and cannot replace it.

```sh
chown -R root:root /opt/crok-image
find /opt/crok-image -type d -exec chmod 0755 {} +
find /opt/crok-image -type f -exec chmod 0644 {} +
if [ -d /opt/crok-image/venv/bin ]; then
  find /opt/crok-image/venv/bin -type f -exec chmod 0755 {} +
fi
for script in fetch-sdxl-config.sh install-model.sh install-sdxl-config.sh; do
  if [ -f "/opt/crok-image/$script" ]; then
    chmod 0755 "/opt/crok-image/$script"
  fi
done

chown root:root /var/lib/crok-image/models
chmod 0755 /var/lib/crok-image/models
if [ -f /var/lib/crok-image/models/sd_xl_base_1.0.safetensors ]; then
  chown root:root /var/lib/crok-image/models/sd_xl_base_1.0.safetensors
  chmod 0644 /var/lib/crok-image/models/sd_xl_base_1.0.safetensors
fi
if [ -d /var/lib/crok-image/models/sdxl-config ]; then
  chown -R root:root /var/lib/crok-image/models/sdxl-config
  find /var/lib/crok-image/models/sdxl-config -type d -exec chmod 0755 {} +
  find /var/lib/crok-image/models/sdxl-config -type f -exec chmod 0644 {} +
fi
```

`/var/lib/crok-image/cache` and `/var/lib/crok-image/output` stay `crok-image:crok-image`, mode `0750`.

### 5. Reconcile the env file

`/etc/crok-image.env` overrides the unit. A line `HF_HOME=/var/lib/crok-image/.cache/huggingface` sends the cache to a directory the unit cannot write. Both names belong on `/var/lib/crok-image/cache`. The token, the TLS paths, and the weight path stay as they are.

```sh
sed -i \
  -e 's|^HF_HOME=.*|HF_HOME=/var/lib/crok-image/cache|' \
  -e 's|^HUGGINGFACE_HUB_CACHE=.*|HUGGINGFACE_HUB_CACHE=/var/lib/crok-image/cache|' \
  /etc/crok-image.env
grep -q '^HF_HOME=' /etc/crok-image.env || echo 'HF_HOME=/var/lib/crok-image/cache' >> /etc/crok-image.env
grep -q '^HUGGINGFACE_HUB_CACHE=' /etc/crok-image.env || echo 'HUGGINGFACE_HUB_CACHE=/var/lib/crok-image/cache' >> /etc/crok-image.env
```

A second run writes the same two lines.

### 6. Install the unit

```sh
install -m 0644 /root/crok-image.service.new /etc/systemd/system/crok-image.service
```

### 7. Reload systemd

```sh
systemctl daemon-reload
```

### 8. Restart

```sh
systemctl enable crok-image
systemctl restart crok-image
systemctl is-active crok-image
```

`is-active` prints `active`. A namespace error here means cache or output is missing and the unit on disk is still the one without the `-` prefix. Step 6 installs the unit that tolerates a missing path, and step 2 creates the paths.

### 9. Verify one image

Confirm the service user can read the code, the virtualenv, the weight, and the config, and can write the cache and the output directory. Then draw one picture. Loopback needs no token.

```sh
runuser -u crok-image -- test -r /opt/crok-image/gateway.py
runuser -u crok-image -- test -x /opt/crok-image/venv/bin/python
runuser -u crok-image -- test -r /var/lib/crok-image/models/sd_xl_base_1.0.safetensors
runuser -u crok-image -- test -r /var/lib/crok-image/models/sdxl-config/model_index.json
runuser -u crok-image -- test -w /var/lib/crok-image/cache
runuser -u crok-image -- test -w /var/lib/crok-image/output
curl -fsS http://127.0.0.1:11444/health
tr '\0' '\n' < /proc/$(systemctl show -p MainPID --value crok-image)/environ | grep -E '^(HF_HOME|HUGGINGFACE_HUB_CACHE|SDXL_CONFIG)='
```

`HF_HOME` and `HUGGINGFACE_HUB_CACHE` are `/var/lib/crok-image/cache`. `SDXL_CONFIG` is `/var/lib/crok-image/models/sdxl-config`.

```sh
id=$(curl -fsS -H 'Content-Type: application/json' \
  -d '{"model":"sdxl","prompt":"a red square on a white field","width":1024,"height":1024,"steps":10,"seed":1}' \
  http://127.0.0.1:11444/v1/images | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
python3 - "$id" <<'PY'
import json, sys, time, urllib.request
url = "http://127.0.0.1:11444/v1/images/" + sys.argv[1]
for _ in range(40):
    with urllib.request.urlopen(url, timeout=30) as res:
        body = json.load(res)
    print(body.get("status"), body.get("error") or "")
    if body.get("status") == "done":
        sys.exit(0)
    if body.get("status") == "error":
        sys.exit(1)
    time.sleep(10)
sys.exit("timed out waiting for the picture")
PY
```

`done` is the successful picture. Chat may hold the card for up to 180 seconds before the picture starts. An error that says `SDXL_CONFIG is missing` means step 3 did not install the config. The worker prints that and exits before it imports diffusers. Running this step again draws another picture.

### 10. Roll back

Run this only when the service does not come back. It restores the env file and the unit from the first backup, then reloads and restarts. The weight file stays where it is.

```sh
stamp=/root/crok-image-migrate
cp -a "$stamp/crok-image.env" /etc/crok-image.env
if [ -f "$stamp/crok-image.service" ]; then
  cp -a "$stamp/crok-image.service" /etc/systemd/system/crok-image.service
fi
systemctl daemon-reload
systemctl restart crok-image
systemctl is-active crok-image
```

Put the weight owner back only when `$stamp/modes.txt` shows that file was `crok-image` and the restored unit still needs that owner. Read the saved line, then:

```sh
chown crok-image:crok-image /var/lib/crok-image/models/sd_xl_base_1.0.safetensors
chmod 0644 /var/lib/crok-image/models/sd_xl_base_1.0.safetensors
```

Leave `/opt/crok-image` at `0755` directories and `0644` files when `crok-image` could not read the tree. That mode is what lets the service user read a root-owned install. The cache and output directories can stay.

## 6. CROK app hosts (the app container and the staging container)

In `/etc/crok/env.d/integrations.env`:

```
LOCAL_AI_IMAGE_URL=https://192.0.2.31:11445
LOCAL_AI_IMAGE_TOKEN=<the same secret as IMAGE_GATEWAY_TOKEN>
```

Trust the GPU CA the same way the chat gateway's CA is trusted (`NODE_EXTRA_CA_CERTS` pointing at that CA certificate). Restart `crok` so the process sees the new names.

An owner or admin then opens Local AI → Images and turns on SDXL, and sets the daily limits. The filter (sexual content and graphic violence, on by default, plus extra words) is the owner's. The minor-safety floor stays on either way.

## Queue and time

The gateway runs one worker. The screen shows the place in line and a time. The first SDXL 1024×1024, 30 steps, is about 31 seconds when chat has to unload (about 8 seconds to unload, about 15 seconds to load SDXL, about 0.25 seconds a step). Later pictures use the average of the last finished runs and say so. Until one run of that size has finished, the screen says the number is an estimate.

## What is not on this host

- No ComfyUI port.
- No Hugging Face call from the gateway or the worker. `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1` are set in `crok-image.env.example` and in the unit, and the worker sets them again before it imports diffusers. A missing `SDXL_CONFIG` is an error. The worker prints `SDXL_CONFIG is missing` and exits before it imports diffusers. It does not download the config.
- No FLUX.1-dev.
- The receipt and bid programs do not run here. They run on node1. See the root `README.md`.
- The journal line is the path and the status. The prompt is not logged. CROK's usage table stores the person, the model, the time, the image count, and the seconds. It does not store the prompt or the picture. The picture is sealed for the person who asked.
