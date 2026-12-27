#!/bin/bash
# SSH a signed .deb to $SSH_HOST. Stdin is the package. The signature is one
# base64 argument so the remote gate can check it before install.
# SSH_HOST is crok-prod, crok-staging, or crok-staging-2, matching that runner's ssh config.
# When CROK_DEPLOY_KNOWN_HOSTS is set, it is the known-hosts file for every alias.
set -euo pipefail
host=${SSH_HOST:?}
case "$host" in
  crok-prod|crok-staging|crok-staging-2) ;;
  *) echo "::error::SSH host must be crok-prod, crok-staging, or crok-staging-2"; exit 1 ;;
esac
shopt -s nullglob
debs=(packaging/out/crok_*.deb)
if [ "${#debs[@]}" -ne 1 ]; then
  echo "::error::expected one .deb in packaging/out, found ${#debs[@]}"
  exit 1
fi
deb=${debs[0]}
asc="$deb.asc"
[ -f "$asc" ] || { echo "::error::missing signature $asc"; exit 1; }
sha=$(sha256sum "$deb" | awk '{print $1}')
sig=$(base64 -w0 "$asc")
printf '%s\n' "$sha" | grep -Eq '^[0-9a-f]{64}$' || { echo "::error::package checksum is not 64 hex characters"; exit 1; }
printf '%s' "$sig" | grep -Eq '^[A-Za-z0-9+/=]+$' || { echo "::error::signature token is missing"; exit 1; }
install -d -m 700 "$HOME/.ssh"
ssh_opts=(-p 22 -o StrictHostKeyChecking=yes -o BatchMode=yes -o IdentitiesOnly=yes)
if [ -n "${CROK_DEPLOY_SSH_KEY:-}" ]; then
  printf '%s\n' "$CROK_DEPLOY_SSH_KEY" > "$HOME/.ssh/crok_deploy"
  chmod 600 "$HOME/.ssh/crok_deploy"
  ssh_opts+=(-i "$HOME/.ssh/crok_deploy")
  trap 'rm -f "$HOME/.ssh/crok_deploy"' EXIT
fi
if [ -n "${CROK_DEPLOY_KNOWN_HOSTS:-}" ]; then
  printf '%s\n' "$CROK_DEPLOY_KNOWN_HOSTS" > "$HOME/.ssh/known_hosts"
  chmod 644 "$HOME/.ssh/known_hosts"
  ssh_opts+=(-o "UserKnownHostsFile=$HOME/.ssh/known_hosts")
fi
if [ -n "${CROK_DEPLOY_USER:-}" ]; then
  target="$CROK_DEPLOY_USER@$host"
else
  target="$host"
fi
ssh "${ssh_opts[@]}" "$target" "deploy $sha $sig" < "$deb"
