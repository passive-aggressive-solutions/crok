#!/bin/bash
# Download the pinned open-source scanners into this runner's tool cache.
# Semgrep Community Edition is installed from PyPI with uv because the CI
# image has Python and no pip. No account, no paid service, no upload.
set -euo pipefail

GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
OSV_VERSION=2.7.1
OSV_SHA256=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8
UV_VERSION=0.13.8
UV_SHA256=5acfd9177cfecf0bf87578f059728215ccc884388988f55f7a65041b57387d91
SEMGREP_VERSION=1.185.0

if ! python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)'; then
  echo "::error::Semgrep ${SEMGREP_VERSION} needs Python 3.10 or newer (glibc 2.34 or newer)."
  exit 1
fi

root="${RUNNER_TOOL_CACHE:-.cache}/crok-security"
bin="${root}/bin"
mkdir -p "$bin"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() {
  local url="$1" dest="$2" sum="$3"
  curl -fsSL --retry 3 --retry-delay 2 -o "$dest" "$url"
  echo "${sum}  ${dest}" | sha256sum -c -
}

if ! "$bin/gitleaks" version 2>/dev/null | grep -q "^${GITLEAKS_VERSION}$"; then
  fetch \
    "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
    "$tmp/gitleaks.tar.gz" \
    "$GITLEAKS_SHA256"
  tar -xzf "$tmp/gitleaks.tar.gz" -C "$tmp" gitleaks
  install -m 0755 "$tmp/gitleaks" "$bin/gitleaks"
fi

if ! "$bin/osv-scanner" --version 2>/dev/null | grep -q "osv-scanner version: ${OSV_VERSION}"; then
  fetch \
    "https://github.com/google/osv-scanner/releases/download/v${OSV_VERSION}/osv-scanner_linux_amd64" \
    "$tmp/osv-scanner" \
    "$OSV_SHA256"
  install -m 0755 "$tmp/osv-scanner" "$bin/osv-scanner"
fi

# Installing beside the system Python leaves pysemgrep off PATH. osemgrep
# then fails with "execvp pysemgrep". A virtualenv puts semgrep and pysemgrep
# in one bin directory, and that Python reports the same directory as its
# scripts path.
semgrep_venv="${root}/semgrep-${SEMGREP_VERSION}-venv"
wrapper="${bin}/semgrep"
if ! PATH="${semgrep_venv}/bin:${PATH}" "${semgrep_venv}/bin/semgrep" --version 2>/dev/null | grep -q "^${SEMGREP_VERSION}$"; then
  if [ ! -x "$bin/uv" ] || ! "$bin/uv" --version 2>/dev/null | grep -q "^uv ${UV_VERSION}"; then
    fetch \
      "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-gnu.tar.gz" \
      "$tmp/uv.tar.gz" \
      "$UV_SHA256"
    tar -xzf "$tmp/uv.tar.gz" -C "$tmp"
    uv_bin=$(find "$tmp" -type f -name uv | head -n 1)
    if [ -z "$uv_bin" ]; then
      echo "::error::uv archive did not contain the uv binary."
      exit 1
    fi
    install -m 0755 "$uv_bin" "$bin/uv"
  fi
  rm -rf "$semgrep_venv" "${root}/semgrep-${SEMGREP_VERSION}"
  "$bin/uv" venv --python python3 "$semgrep_venv"
  UV_NO_PROGRESS=1 "$bin/uv" pip install --python "${semgrep_venv}/bin/python" "semgrep==${SEMGREP_VERSION}"
fi

cat > "$wrapper" << EOF
#!/bin/sh
export PATH='${semgrep_venv}/bin':"\$PATH"
export SEMGREP_SEND_METRICS=off
export SEMGREP_ENABLE_VERSION_CHECK=0
exec '${semgrep_venv}/bin/semgrep' "\$@"
EOF
chmod 0755 "$wrapper"

"$bin/gitleaks" version
"$bin/osv-scanner" --version
"$bin/semgrep" --version

if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$bin" >> "$GITHUB_PATH"
  echo "${semgrep_venv}/bin" >> "$GITHUB_PATH"
fi
echo "security tools ready in ${bin}"
