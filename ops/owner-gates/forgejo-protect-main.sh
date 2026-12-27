#!/bin/sh
# Branch protection for main on Forgejo: the owner merge gate (docs: ops/owner-gates/README.md).
# DRY RUN BY DEFAULT. It reads the current rule, writes a backup, and prints the change.
# Nothing changes on Forgejo unless --apply is given. Run it only with the owner's OK.
#
#   FORGEJO_URL=https://192.0.2.27 FORGEJO_REPO=crok/CROK \
#   FORGEJO_ADMIN_TOKEN_FILE=/root/forgejo-admin.token \
#   MERGE_USERS="owner-login,merge-bot-login" \
#   sh ops/owner-gates/forgejo-protect-main.sh [--apply] [--cacert FILE]
#
# What it sets on main (keeps every status context already required, and adds crok/owner-approval):
#   enable_status_check, status_check_contexts += crok/owner-approval
#   enable_merge_whitelist, merge_whitelist_usernames = MERGE_USERS (the coder runner's user is never listed)
#   enable_push, enable_push_whitelist with PUSH_USERS (default: nobody pushes to main directly)
#   block_on_outdated_branch (behind main = no merge), dismiss_stale_approvals
# The admin token is read from a file and sent as a header. It is never printed.
# Undo: sh ops/owner-gates/forgejo-protect-main.sh --restore BACKUP.json --apply
set -eu

URL=${FORGEJO_URL:-https://192.0.2.27}
REPO=${FORGEJO_REPO:-crok/CROK}
BRANCH=${FORGEJO_BRANCH:-main}
CONTEXT=crok/owner-approval
APPLY=0
RESTORE=""
CACERT=${FORGEJO_CACERT:-}
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --restore) RESTORE=$2; shift ;;
    --cacert) CACERT=$2; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
TOKEN_FILE=${FORGEJO_ADMIN_TOKEN_FILE:-}
[ -n "$TOKEN_FILE" ] && [ -r "$TOKEN_FILE" ] || { echo "Set FORGEJO_ADMIN_TOKEN_FILE to a readable file holding a repo-admin token." >&2; exit 1; }

API="$URL/api/v1/repos/$REPO/branch_protections"
hdr=$(mktemp); chmod 600 "$hdr"
trap 'rm -f "$hdr"' EXIT
printf 'Authorization: token %s\n' "$(tr -d '\r\n' < "$TOKEN_FILE")" > "$hdr"
set -- -sS -H @"$hdr" -H 'Accept: application/json'
[ -n "$CACERT" ] && set -- "$@" --cacert "$CACERT"

current=$(curl "$@" "$API/$BRANCH")
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="branch-protection-$BRANCH-$stamp.json"
printf '%s\n' "$current" > "$backup"
echo "Current rule saved to $backup"

if [ -n "$RESTORE" ]; then
  body=$(python3 - "$RESTORE" <<'PY'
import json, sys
cur = json.load(open(sys.argv[1]))
keys = ["enable_push", "enable_push_whitelist", "push_whitelist_usernames", "enable_merge_whitelist",
        "merge_whitelist_usernames", "enable_status_check", "status_check_contexts", "required_approvals",
        "enable_approvals_whitelist", "approvals_whitelist_username", "block_on_outdated_branch",
        "dismiss_stale_approvals", "block_on_rejected_reviews"]
print(json.dumps({k: cur[k] for k in keys if k in cur}))
PY
)
else
  body=$(printf '%s' "$current" | CONTEXT="$CONTEXT" MERGE_USERS="${MERGE_USERS:-}" PUSH_USERS="${PUSH_USERS:-}" python3 -c '
import json, os, sys
raw = sys.stdin.read().strip()
try:
    cur = json.loads(raw) if raw else {}
except ValueError:
    cur = {}
if not isinstance(cur, dict) or "message" in cur:
    cur = {}
merge = [u.strip() for u in os.environ["MERGE_USERS"].split(",") if u.strip()]
if not merge:
    sys.exit("Set MERGE_USERS to the Forgejo logins allowed to merge (the owner, and the merge bot if it keeps merging).")
push = [u.strip() for u in os.environ["PUSH_USERS"].split(",") if u.strip()]
contexts = list(cur.get("status_check_contexts") or [])
if os.environ["CONTEXT"] not in contexts:
    contexts.append(os.environ["CONTEXT"])
print(json.dumps({
    "enable_status_check": True,
    "status_check_contexts": contexts,
    "enable_merge_whitelist": True,
    "merge_whitelist_usernames": merge,
    "enable_push": True,
    "enable_push_whitelist": True,
    "push_whitelist_usernames": push,
    "block_on_outdated_branch": True,
    "dismiss_stale_approvals": True,
}))')
fi

echo "Planned rule for $REPO $BRANCH:"
printf '%s\n' "$body" | python3 -m json.tool

if [ "$APPLY" != 1 ]; then
  echo "Dry run. Nothing was changed. Add --apply to write this rule."
  exit 0
fi
code=$(printf '%s' "$body" | curl "$@" -o /dev/null -w '%{http_code}' -X PATCH -H 'Content-Type: application/json' --data-binary @- "$API/$BRANCH")
echo "PATCH $BRANCH: HTTP $code"
[ "$code" = 200 ] || { echo "Forgejo did not accept the rule. The backup is $backup." >&2; exit 1; }
