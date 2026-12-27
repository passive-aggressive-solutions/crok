# Owner merge gate

The goal: a pull request reaches main only after the checks pass and the software owner approved that pull request at its exact head commit, with step-up.

## Pieces

| Piece | Where | State after merge |
| --- | --- | --- |
| Approve merge (step-up: passkey first, then secure email link, then authenticator; no SMS) | Diagnostics > Deploys > Approvals | Live, but only records and posts a status |
| Approval record (pull request, head commit, approver, method, time) | table `owner_merge_approvals` (migration 0280) | Live |
| Commit status `crok/owner-approval` posted to Forgejo for that head commit | `src/lib/owner-gates.server.ts` with `CROK_FORGEJO_STATUS_TOKEN` | Off until the token is set |
| Branch protection on main that requires that status and limits who may merge | `forgejo-protect-main.sh` | Not applied |

A new push gives the pull request a new head commit. That commit has no `crok/owner-approval` status, so the gate closes again until the owner approves the new commit. Approving an old commit is refused ("moved to ...").

Only the software owner account can approve. A business owner or admin who can open Deploys sees "Approvals are for the software owner account only." and gets 403 on the approval call. A server with step-up off refuses every approval.

## Turn on (each step needs the owner's OK)

1. Create a Forgejo user for CROK's status posts (for example `crok-gate`) with write access to `crok/CROK`, not on the merge whitelist. Make a token (scope `write:repository`). On production put it in `/etc/crok/env.d/owner-gates.env` (mode 640, root:crok) as `CROK_FORGEJO_STATUS_TOKEN=...` and restart the app. Never paste the value into chat.
2. Approve one open pull request on the Approvals tab. Check that the pull request shows `crok/owner-approval` as success.
3. Dry run the branch rule, then apply it with an admin token file:
   ```sh
   FORGEJO_ADMIN_TOKEN_FILE=/root/forgejo-admin.token MERGE_USERS="<owner login>,<merge bot login>" \
     sh ops/owner-gates/forgejo-protect-main.sh --cacert /etc/nginx/tls/forgejo.crt          # dry run
   ... --apply                                                                              # writes it
   ```
   The coder runner's Forgejo user must not be in `MERGE_USERS`. The script keeps every status already required (the eight checks) and adds `crok/owner-approval`.
4. Demo: try to merge a test pull request with the coder runner's token (`POST /pulls/N/merge`): Forgejo answers 403 or 405. Then merge it with the merge user before approval: refused, the status is missing. Approve on the tab, merge again: accepted.

## Known limit and the merge script

Forgejo lets any user with write access post a commit status, and the coder user needs write access to push its branch. So a status named `crok/owner-approval` from another user is possible. Two guards close that:

- The merge whitelist: only the listed users can merge at all, and the coder user is not one.
- The merge script used by the merge bot should check that the `crok/owner-approval` status on the head commit was created by the CROK status user before it merges (Forgejo returns `creator.login` on each status). That is a separate change to the bot's merge script, made only when this gate is turned on, so the current merge flow does not break first.

A stronger, Forgejo-only variant is also possible: require one approving review from an approvals whitelist that holds only the owner's Forgejo account, with stale approvals dismissed. That needs the owner to click Approve in Forgejo as well, and Forgejo's own sign-in step-up applies.

## Rollback

Restore the saved rule: `sh ops/owner-gates/forgejo-protect-main.sh --restore branch-protection-main-<stamp>.json --apply`. Unset `CROK_FORGEJO_STATUS_TOKEN` to stop posting. The tab and the table stay and do nothing on their own.
