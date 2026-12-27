#!/usr/bin/env bash
# CROK Mail: install / bootstrap Stalwart inside the mail LXC (Debian 12). Run as root.
#   bash install-stalwart.sh            # install + start in bootstrap mode
#   bash install-stalwart.sh bootstrap  # finish setup through the API (prints the permanent admin once)
set -euo pipefail
VERSION=${VERSION:-v0.16.26}
HOSTNAME_FQDN=${HOSTNAME_FQDN:-mail.crok.us.com}
DOMAIN=${DOMAIN:-lab.crok.us.com}
ENV_FILE=/etc/stalwart/stalwart.env

if [[ "${1:-}" == "bootstrap" ]]; then
  RA=$(grep -E '^STALWART_RECOVERY_ADMIN=' "$ENV_FILE" | cut -d= -f2-)
  [[ -n "$RA" ]] || { echo "STALWART_RECOVERY_ADMIN missing in $ENV_FILE"; exit 1; }
  BODY=$(jq -nc --arg h "$HOSTNAME_FQDN" --arg d "$DOMAIN" '{
    using:["urn:ietf:params:jmap:core","urn:stalwart:jmap"],
    methodCalls:[["x:Bootstrap/set",{update:{singleton:{
      serverHostname:$h, defaultDomain:$d, requestTlsCertificate:false, generateDkimKeys:true,
      dataStore:{"@type":"RocksDb", path:"/var/lib/stalwart/", blobSize:16834, bufferSize:134217728, poolWorkers:null, cacheSize:134217728},
      directory:{"@type":"Internal"},
      tracer:{"@type":"Stdout", level:"info", ansi:false, multiline:false, enable:true, lossy:false, events:{}, eventsPolicy:"exclude"},
      dnsServer:{"@type":"Manual"}}}},"c1"]]}')
  OUT=$(curl -fsS -u "$RA" -X POST http://127.0.0.1:8080/jmap/ -H 'content-type: application/json' -d "$BODY")
  echo "$OUT" | jq '.methodResponses[0][1]'
  echo
  echo "Save the username/secret above in the password manager NOW (shown once). Then: systemctl restart stalwart"
  exit 0
fi

apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
DEBIAN_FRONTEND=noninteractive apt-get -y install curl jq ca-certificates nftables unattended-upgrades
curl --proto '=https' --tlsv1.2 -sSf https://get.stalw.art/install.sh -o /root/stalwart-install.sh
echo "installer sha256: $(sha256sum /root/stalwart-install.sh | cut -d' ' -f1)  (compare with github.com/stalwartlabs/stalwart/blob/main/install.sh)"
# The installer always fetches 'latest'; pin by checking the version afterwards.
sh /root/stalwart-install.sh
INSTALLED=$(/usr/local/bin/stalwart --version | awk '{print $NF}')
echo "Installed Stalwart $INSTALLED (runbook pinned $VERSION)"
[[ "v$INSTALLED" == "$VERSION" ]] || echo "WARNING: version differs from the runbook pin; read the release notes before bootstrap."

PW=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | cut -c1-28)
sed -i '/^#\?STALWART_RECOVERY_ADMIN=/d;/^#\?STALWART_HOSTNAME=/d' "$ENV_FILE"
{ echo "STALWART_RECOVERY_ADMIN=admin:$PW"; echo "STALWART_HOSTNAME=$HOSTNAME_FQDN"; } >> "$ENV_FILE"
chmod 0640 "$ENV_FILE"
systemctl restart stalwart
sleep 3
echo "Bootstrap admin (temporary, remove from $ENV_FILE after setup): admin / $PW"
echo "Next: bash $0 bootstrap"
