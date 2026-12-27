# LAN-only mode

An install-wide switch, **off by default**. When it is on, CROK answers only clients on the allowed
networks. Every other request gets a 403 before any page, API, or server function runs, and the
public tunnel (any Cloudflare header) is refused.

- **Where:** My settings > Security > LAN-only mode. Only an owner sees it.
- **Step-up:** saving asks for the default step-up method (passkey first), action `lan_only.set`.
- **Default networks:** `10.0.0.0/8`, `172.16.0.0/12`, `192.168/16` (RFC 1918), `100.64/10`
  (overlay VPN / CGNAT), and `fc00::/7` (IPv6 unique-local, which includes overlay VPN's IPv6 range).
  Up to 32 entries; a catch-all (`/0`) is refused.
- **No self-lockout:** turning it on is refused when the address you are saving from is outside the list.
- **Client address:** the same rules as home-only mail. Through the office LAN listener the client is
  the last `X-Forwarded-For` entry the local proxy wrote; otherwise it is the socket address.
  Forwarding headers on a loopback request without the listener secret are not trusted.
- **Stored in:** `crok_lan_only` (migration 0284), one row, install row policy. The middleware keeps a
  10-second copy in memory. If the database cannot be read it keeps the last value it saw; before the
  first good read the mode counts as off.

## Recovery from the server console

Requests from the server itself (loopback, no forwarding headers) are always allowed. Two ways to
switch the mode off without a browser:

1. `node scripts/lan-only-recover.mjs` shows the saved switch. `--apply` turns it off (the networks
   list is kept). Load the CROK environment first so `DATABASE_URL` is set.
2. Put `CROK_LAN_ONLY=off` in the service environment and restart CROK. This forces the mode off
   without touching the saved switch. Remove the line to let the saved switch apply again.

## Rollback

Switch it off (UI, script, or env). The down file `migrations/down/0284_alerts_and_lan_only.sql`
drops the table; with no table the mode reads as off.
