# CROK group video (LiveKit) — setup notes

Group meetings in Shop Chat use a self-hosted LiveKit server. One-to-one voice and
video stay on the existing peer-to-peer path (`GET /api/ice`, coturn on **the TURN container
`crok-turn`**). Text chat does not use LiveKit.

The app hides group calls until `LIVEKIT_URL` is set and that server answers.

## Containers (node2)

Do not put LiveKit on **the virus scan container**. That container is **`crok-clamav`**.

| CT | Name | LAN | Role |
|---|---|---|---|
| 875 | `crok-turn` | 192.0.2.75 (as built) | coturn for 1:1 calls. Unchanged. |
| 876 | `crok-clamav` | (existing) | File scan. Not media. |
| 877 | `crok-media` | 192.0.2.78 | livekit-server and a local Redis bound to 127.0.0.1. HTTP API `http://192.0.2.78:7880`. |
| 878 | `crok-egress` | 192.0.2.79 | LiveKit Egress, later. File output only, under `/srv/recordings/`. |

Suggested size for the media container: 8 vCPU, 8 GB RAM, 16 GB disk, unprivileged Debian 12,
static `192.0.2.78/24`. the recording container waits until recording is built.

## App environment

Set these on the CROK server only (`/etc/crok/env.d/integrations.env`). Never
commit them and never return them to the browser.

| Variable | Purpose |
|---|---|
| `LIVEKIT_URL` | `wss://rtc.crok.us.com`. Browsers connect here. Unset hides group calls. |
| `LIVEKIT_API_KEY` | LiveKit API key. The token route signs with this. |
| `LIVEKIT_API_SECRET` | LiveKit API secret. Stays on the server. |

Those are the only three names. The room API is the HTTP form of `LIVEKIT_URL`:
`https://rtc.crok.us.com`. That is the same LiveKit process as
`http://192.0.2.78:7880` on the media container. `room.auto_create` is off, so
`POST /api/rtc/token` creates the room (or uses the one already there) before it
returns a join token. Empty rooms close after 5 minutes. A room holds at most 50
people.

Diagnostics → System lists **Group video** with reachability: not set up, not
reachable, or reachable (and whether credentials are missing). The check is
`GET /` on the HTTP form of `LIVEKIT_URL` (a `wss://` URL is probed as `https://`).
LiveKit answers `200 OK`. A connection failure hides group calls. One-to-one
calls keep working.

## Token

`POST /api/rtc/token` with `{ "conversationId": <thread id> }` is signed-in only.
The caller must be a member of that group thread and of its shop. An owner or
admin of a different shop is refused. The platform developer account is the only
shop bypass, and they still have to be in the thread. Tokens last 10 minutes.
The room name is `shop-<shop id>-c<thread id>`. The person who starts the meeting,
and an owner or admin of that shop, join as host (they can mute and remove).
Everyone else joins as a participant. Screen share is included.

## Network (needs the owner's OK before any forward)

| Name / port | To | Purpose |
|---|---|---|
| `rtc.crok.us.com` 443 TCP (WSS) | the media container port 7880 | Signaling. Media does not go through Cloudflare. |
| WAN UDP 7882 | the media container `192.0.2.78` | LiveKit media, single UDP port. |
| WAN TCP 7881 | the media container `192.0.2.78` | ICE over TCP. |
| 7880 HTTP API and Redis 6379 | LAN only | Room API and Redis. Do not forward Redis. |

the TURN container ports (3478, 5349, 49160–49200) stay as they are for 1:1 relay.

## Not in this step

Egress on the recording container, town halls, and the installer module are later. When recording
is added, Egress writes files under `/srv/recordings/` (a disk path, not S3 or
any other cloud bucket). Chat does not depend on this server. If the media container is down,
group calls disappear and 1:1 calls are unchanged.
