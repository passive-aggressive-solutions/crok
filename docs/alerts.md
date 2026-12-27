# Diagnostics > Alerts

Self-hosted alerts on numbers CROK already measures. **Every rule is off** until someone with
Diagnostics write turns it on, and email is a second switch per rule.

| Rule | Measures | Default threshold | Severity |
|---|---|---|---|
| Health checks failing | database `select 1`, file scan (ClamAV) probe | 1 failing | critical |
| Background jobs failed in the last hour | jobs that used every retry | 5 | warning |
| Data disk used | the CROK data folder's disk | 90 % | critical |
| Newest backup older than | newest file in `CROK_BACKUP_DIR` (skipped when unset) | 30 hours | critical |
| Last deploy failed | the newest finished row in the Deploys log | failed or rolled back | critical |

- **When:** every five minutes on the production server (`server/plugins/crok-alerts.ts`), and on
  **Check now**. With every rule off a check reads and writes nothing. `CROK_ALERTS_POLL=0` stops the timer.
- **Raised in CROK:** open alerts show at the top of the Alerts tab with Acknowledge. An alert closes
  on the first check where its rule no longer fires, or when its rule is turned off.
- **Email:** through the existing system mail path to the install owners, once when an alert opens and
  once when it clears, only for rules whose email switch is on.
- **History:** cleared alerts are kept. Nothing deletes alert rows and there is no time-based cleanup.
- **Who:** Diagnostics read sees alerts. Rule changes, Acknowledge, and Check now need Diagnostics write.
- **Stored in:** `crok_alert_rule` and `crok_alert` (migration 0284), install row policy.

## Rollback

Turn the rules off (nothing is checked). The down file drops both tables.
