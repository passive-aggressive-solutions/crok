# CROK call relay (coturn TURN server) — setup for Admin

CROK chat calls (and multiplayer rooms) get STUN + short-lived TURN credentials from
`GET /api/ice` (signed-in users only). TURN uses coturn's REST-API shared secret: the
server never stores user passwords; each credential is `HMAC-SHA1(TURN_SECRET, "<expiry>:<userId>")`
and expires after 1 hour. Nothing on the relay is usable without a credential CROK issued.

**Before any live change, confirm with the owner in your chat (and with the network admin for conflicts).
DNS and the OPNsense port-forwards need the owner's direct OK in that turn.**

## 1. Container (node2 suggested)

- New **unprivileged** Debian 12 LXC: **the TURN container `crok-turn`**, 1 vCPU, 512 MB RAM, 4 GB disk,
  static LAN IP `192.0.2.77/24`, gw `192.0.2.1`. Do not clone the template container.
- `apt update && apt -y full-upgrade && apt -y install coturn certbot python3-certbot-dns-cloudflare`

## 2. Shared secret (never printed)

```bash
umask 077
install -d -m 700 /etc/coturn
openssl rand -hex 32 | tr -d '\n' > /etc/coturn/secret     # root:root 0600, not echoed
chown root:turnserver /etc/coturn/secret && chmod 640 /etc/coturn/secret
```

coturn reads it through `static-auth-secret` in a root-only include generated without echoing:

```bash
( printf 'static-auth-secret='; cat /etc/coturn/secret; printf '\n' ) > /etc/coturn/secret.conf
chown root:turnserver /etc/coturn/secret.conf && chmod 640 /etc/coturn/secret.conf
```

## 3. `/etc/turnserver.conf`

```ini
listening-port=3478
tls-listening-port=5349
listening-ip=192.0.2.77
relay-ip=192.0.2.77
external-ip=<WAN_IP>/192.0.2.77
min-port=49160
max-port=49200
realm=turn.crok.us.com
server-name=turn.crok.us.com

use-auth-secret
# static-auth-secret comes from /etc/coturn/secret.conf (see below)
fingerprint
no-cli
no-multicast-peers
no-tlsv1
no-tlsv1_1
stale-nonce=600
user-quota=12
total-quota=120
max-bps=3000000

cert=/etc/coturn/tls/fullchain.pem
pkey=/etc/coturn/tls/privkey.pem

# No relaying into private/internal networks (stops use as a pivot into the LAN)
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=the 100.64/10 range
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.0.0.0-192.0.0.255
denied-peer-ip=the 192.168/16 range
denied-peer-ip=198.18.0.0-198.19.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
# Office-to-office calls on the LAN connect directly and don't need the relay.
# If needed later, allow only the relay itself: allowed-peer-ip=192.0.2.77

syslog
simple-log
no-stdout-log
# coturn does not log the shared secret; keep verbose off so credentials never hit logs
```

Append the secret include (coturn has no include directive, so pass it via the unit):

```bash
mkdir -p /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/override.conf <<'X'
[Service]
ExecStart=
ExecStart=/bin/sh -c 'exec /usr/bin/turnserver -c /etc/turnserver.conf $(cat /etc/coturn/secret.conf | sed "s/^/--/")'
X
```

(Arguments are visible in `ps` only to root inside the CT; alternatively append `secret.conf`'s line
to `/etc/turnserver.conf` with `cat >>` and set that file `640 root:turnserver` — either way, never `cat` it to the terminal.)

Enable: `sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn; systemctl daemon-reload; systemctl enable --now coturn`

## 4. TLS certificate (turns: on 5349)

Cloudflare origin certs are **not** trusted by browsers, so use Let's Encrypt via DNS-01:

```bash
install -m 600 /dev/null /root/.cf-dns.ini   # put a Cloudflare API token scoped to Zone:DNS:Edit for crok.us.com, via editor (don't echo)
certbot certonly --dns-cloudflare --dns-cloudflare-credentials /root/.cf-dns.ini -d turn.crok.us.com
install -d -m 750 -o root -g turnserver /etc/coturn/tls
```

Deploy hook `/etc/letsencrypt/renewal-hooks/deploy/coturn.sh`:
```bash
#!/bin/sh
install -m 640 -o root -g turnserver /etc/letsencrypt/live/turn.crok.us.com/fullchain.pem /etc/coturn/tls/
install -m 640 -o root -g turnserver /etc/letsencrypt/live/turn.crok.us.com/privkey.pem /etc/coturn/tls/
systemctl restart coturn
```
`chmod +x` it and run it once.

## 5. DNS (the owner's confirmation required)

Cloudflare's proxy **cannot carry TURN** (UDP / raw TCP). `turn.crok.us.com` must be an
**A record, DNS-only (grey cloud)**, pointing at the WAN IP. This exposes the WAN IP for that name —
the owner confirms directly with Admin before creating it.

## 6. OPNsense (Protectli VP2440, LAN 192.0.2.1) — the owner's confirmation required

Firewall ▸ NAT ▸ Port Forward on WAN to `192.0.2.77` (with associated filter rules):

| Proto   | WAN port      | Purpose            |
|---------|---------------|--------------------|
| UDP+TCP | 3478          | STUN / TURN        |
| TCP     | 5349          | TURN over TLS      |
| UDP     | 49160-49200   | relay media range  |

Nothing else. Optionally restrict the CT's outbound in OPNsense to block LAN destinations (defense in depth with `denied-peer-ip`).

## 7. Put the secret on the CROK server (never printed)

Read the secret on the TURN container and write it into `/etc/crok/env.d/integrations.env` on the app container and the staging container (mode 640 `root:crok`). Do not print it and do not put it on a command line that stays in shell history.

```bash
# On the app container and the staging container, as root, after reading the value from the TURN container in your own shell:
# TURN_SECRET=<value from /etc/coturn/secret>
# TURN_URLS=turn:turn.crok.us.com:3478?transport=udp,turn:turn.crok.us.com:3478?transport=tcp,turns:turn.crok.us.com:5349?transport=tcp
```

Optional `STUN_URLS` overrides the STUN list (defaults to the TURN host + Cloudflare/Google STUN).
Restart `crok` after the file changes. The demo (the demo container) needs the same two names in its env file if calls are wanted there.

Rotate: regenerate `/etc/coturn/secret`, rebuild `secret.conf`, restart coturn, write the new value into `integrations.env`, and restart `crok`.
Old credentials die within 1 hour.

## 8. Verify

1. `systemctl status coturn`; `ss -lunpt | grep -E '3478|5349'`.
2. Signed in to CROK, open `https://<crok>/api/ice` in the browser: JSON with `"turn": true`
   and a `username` like `1760…:<userId>`. Signed out it must return 401.
3. https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/ — add
   `turns:turn.crok.us.com:5349?transport=tcp` (and the UDP URL) with the username/credential from step 2,
   *Gather candidates*: expect `relay` candidates. Wrong password must give no relay candidates (auth enforced).
4. Chat Settings shows "Relay server is set up". Set **Call relay → Relay only (testing)** on one browser,
   place a video call from a phone on cellular data; it must connect. Check `journalctl -u coturn` shows the
   allocation (no secrets in the log). Switch back to "Direct when possible".
