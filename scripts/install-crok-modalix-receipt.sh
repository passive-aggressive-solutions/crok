#!/usr/bin/env bash
# Install the CROK receipt reader on the EdgeKit Modalix. Run as the edgekit user (it uses sudo).
# Needs, in the same folder: crok-modalix-receipt.py, crok_http.py, crok-modalix-receipt.service.
# Python env: ~/rcpt/.venv if it already has rapidocr_onnxruntime + Pillow, else /opt/crok-receipt/venv.
# Override with CROK_RECEIPT_VENV=/path/to/venv.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
RUN_USER=$(id -un)
[ "$RUN_USER" != root ] || { echo "Run as edgekit, not root (the script calls sudo)."; exit 1; }
for f in crok-modalix-receipt.py crok_http.py crok-modalix-receipt.service; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f"; exit 1; }
done
sudo test -r /etc/crok-ingest.env || { echo "/etc/crok-ingest.env is missing (install crok-sentinel first)"; exit 1; }
sudo grep -qE '^(UPS_INGEST_TOKEN|INGEST_TOKEN)=.' /etc/crok-ingest.env || { echo "no UPS_INGEST_TOKEN in /etc/crok-ingest.env"; exit 1; }

has_deps() { [ -x "$1/bin/python" ] && "$1/bin/python" -c 'import rapidocr_onnxruntime, PIL' 2>/dev/null; }
VENV="${CROK_RECEIPT_VENV:-}"
if [ -z "$VENV" ] && has_deps "$HOME/rcpt/.venv"; then VENV="$HOME/rcpt/.venv"; fi
if [ -z "$VENV" ]; then
  VENV=/opt/crok-receipt/venv
  if ! has_deps "$VENV"; then
    echo "creating $VENV (rapidocr_onnxruntime + Pillow)"
    sudo mkdir -p /opt/crok-receipt
    sudo python3 -m venv "$VENV"
    sudo "$VENV/bin/pip" install -q --upgrade pip
    sudo "$VENV/bin/pip" install -q rapidocr_onnxruntime pillow
  fi
fi
has_deps "$VENV" || { echo "$VENV lacks rapidocr_onnxruntime/Pillow"; exit 1; }
echo "python: $VENV/bin/python  user: $RUN_USER"

sudo install -m 755 "$HERE/crok-modalix-receipt.py" /usr/local/bin/crok-modalix-receipt.py
sudo install -m 755 "$HERE/crok_http.py" /usr/local/bin/crok_http.py
sed -e "s#^ExecStart=.*#ExecStart=$VENV/bin/python /usr/local/bin/crok-modalix-receipt.py#" \
    -e "s#^User=.*#User=$RUN_USER#" \
    "$HERE/crok-modalix-receipt.service" | sudo tee /etc/systemd/system/crok-modalix-receipt.service >/dev/null

"$VENV/bin/python" /usr/local/bin/crok-modalix-receipt.py --self-test
if [ -f "$HOME/rcpt/ace-hardware.jpg" ]; then
  echo "sample read (nothing posted):"
  "$VENV/bin/python" /usr/local/bin/crok-modalix-receipt.py --file "$HOME/rcpt/ace-hardware.jpg" | head -20
fi

sudo systemctl daemon-reload
sudo systemctl enable crok-modalix-receipt.service
sudo systemctl restart crok-modalix-receipt.service
sleep 8
systemctl --no-pager --lines=0 status crok-modalix-receipt.service || true
sudo journalctl -u crok-modalix-receipt.service -n 8 --no-pager
echo "done. Follow it with: sudo journalctl -fu crok-modalix-receipt.service"
