/**
 * CI and local app tests. One `node --test` process so files share the
 * worker pool. `--import` closes every PGLite when its suite finishes;
 * otherwise each file sits on an open WASM runtime for several seconds
 * after the last assertion.
 *
 *   node scripts/test-app.mjs
 *   node scripts/test-app.mjs --shard 2/3
 *   node scripts/test-app.mjs --exclude scripts/schema-drift.test.mjs --shard 1/3
 *
 * `CROK_TEST_CONCURRENCY` overrides the worker count. The default is the
 * CPU count Node can see, capped at 8. `os.availableParallelism()` is 1
 * inside some LXC cgroup layouts even when the container has several CPUs,
 * which makes `node --test` run files one at a time. The visible CPU count
 * is used when it is higher.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const register = pathToFileURL(join(root, "scripts/register-pglite-close.mjs")).href;

/** One test file per connector. A new file is picked up without editing this list. */
function connectorTests() {
  return readdirSync(join(root, "src/lib/connectors"))
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => join("src/lib/connectors", name));
}

export const scriptTests = [
  "scripts/backup-rls.test.mjs",
  "scripts/lan-only-recover.test.mjs",
  "scripts/closed-network-kit.test.mjs",
  "scripts/backup-retention.test.mjs",
  "scripts/update-rollback.test.mjs",
  "scripts/backup-rls-schema-restore.test.mjs",
  "scripts/backup-rls-preflight-extra.test.mjs",
  "scripts/backup-rls-preflight-role.test.mjs",
  "scripts/backup-rls-preflight-schema.test.mjs",
  "scripts/backup-rls-preflight-writes.test.mjs",
  "scripts/packaging.test.mjs",
  "scripts/server-output-resolve.test.mjs",
  "scripts/check-node.test.mjs",
  "scripts/packaging-sh.test.mjs",
  "scripts/setup-proxy.test.mjs",
  "scripts/pglite-close-hook.test.mjs",
  "scripts/test-app.test.mjs",
  "scripts/lab-sites.test.mjs",
  "scripts/db-pool.test.mjs",
  "scripts/deploy-record.test.mjs",
  "scripts/deploy-approval-core.test.mjs",
  "scripts/coder-egress.test.mjs",
  "scripts/worker-package.test.mjs",
  "scripts/estimate-finder-provider.test.mjs",
  "scripts/receipt-workers.test.mjs",
  "scripts/crok-http.test.mjs",
  "scripts/gpu-gateway.test.mjs",
  "scripts/gpu-image.test.mjs",
  "scripts/files-host-inbox.test.mjs",
  "scripts/volume-agent-mount.test.mjs",
  "scripts/e2e.test.mjs",
  "scripts/ai-map-drift.test.mjs",
  "scripts/schema-drift.test.mjs",
  "scripts/frozen-estimate-backfill.test.mjs",
  "scripts/no-runtime-ddl.test.mjs",
  "scripts/app-role.test.mjs",
  "scripts/rls-baseline.test.mjs",
  "scripts/ai-mail-guard.test.mjs",
  "scripts/migration-reapply.test.mjs",
  "scripts/gvoss-0186-bench.test.mjs",
  "scripts/shelf-shop-id.test.mjs",
  "scripts/cubby-owner.test.mjs",
  "scripts/office-scan.test.mjs",
  "scripts/office-session.test.mjs",
  "scripts/office-health.test.mjs",
  "scripts/windows-signin.test.mjs",
  "scripts/math-doctor.test.mjs",
  "scripts/chunk-reload.test.mjs",
  "scripts/ai-chat-scroll.test.mjs",
  "scripts/pane-popup-layout.test.mjs",
  "scripts/proposal-print-pdf.test.mjs",
  "scripts/shutdown.test.mjs",
  "scripts/crok-admin.test.mjs",
  "scripts/sample-seed-gate.test.mjs",
  "scripts/shop-wipe.test.mjs",
  "scripts/security-gate.test.mjs",
];

export const srcTests = [
  "src/lib/app-data/app-data.test.ts",
  "src/lib/app-data/readiness-schedule.test.ts",
  "src/lib/auth/gate-identity.test.ts",
  "src/lib/auth/sign-in-gate.test.ts",
  "src/lib/report-spec.test.ts",
  "src/lib/job-office-match.test.ts",
  "src/lib/home-layout.test.ts",
  "src/lib/gamepad/gamepad.test.ts",
  "src/lib/clock-time.test.ts",
  "src/lib/feedback-core.test.ts",
  "src/lib/feedback-files.test.ts",
  "src/lib/modules.test.ts",
  "src/lib/module-grant-core.test.ts",
  "src/lib/marketing-page.test.ts",
  "src/lib/hardware-page.test.ts",
  "src/lib/company-notices.test.ts",
  "src/lib/active-sessions-core.test.ts",
  "src/lib/patch-notice-core.test.ts",
  "src/lib/shell-notices.test.ts",
  "src/lib/nav-rail.test.ts",
  "src/lib/people-desk.test.ts",
  "src/lib/org-chart-core.test.ts",
  "src/lib/outlook-contacts.test.ts",
  "src/lib/outlook-people-import-core.test.ts",
  "src/lib/nav-flyout.test.ts",
  "src/lib/scroll-padding.test.ts",
  "src/lib/sticky-obstruction.test.ts",
  "src/lib/screens.test.ts",
  "src/lib/job-cards-core.test.ts",
  "src/lib/estimate-desk-tabs.test.ts",
  "src/lib/estimate-builder-core.test.ts",
  "src/lib/estimate-builder-drag.test.ts",
  "src/lib/estimate-builder-canvas-ui.test.ts",
  "src/lib/estimate-builder-copy.test.ts",
  "src/lib/estimate-builder-layout.test.ts",
  "src/lib/estimate-builder-shell.test.ts",
  "src/lib/estimate-builder-single-shell.test.ts",
  "src/lib/estimate-builder-shell-dialog.test.ts",
  "src/lib/command-bar-core.test.ts",
  "src/lib/motion.test.ts",
  "src/lib/assembly-dialog.test.ts",
  "src/lib/assembly-expand.test.ts",
  "src/lib/assembly-block.test.ts",
  "src/lib/assembly-tabs-core.test.ts",
  "src/lib/help/help-mode.test.ts",
  "src/lib/help/screen-help.test.ts",
  "src/lib/help/tour-plan.test.ts",
  "src/lib/help/helper-doc.test.ts",
  "src/lib/help/product-docs.test.ts",
  "src/lib/helper-layout.test.ts",
  "src/lib/kettle-life.test.ts",
  "src/lib/helper-brain-core.test.ts",
  "src/lib/helper-backup-core.test.ts",
  "src/lib/receipt-rules.test.ts",
  "src/lib/local-ai-core.test.ts",
  "src/lib/route-guards.test.ts",
  "src/lib/module-hold-core.test.ts",
  "src/lib/crokpit.test.ts",
  "src/lib/lab-sites.test.ts",
  "src/lib/role-defaults-seed.test.ts",
  "src/lib/estimate-scope.test.ts",
  "src/lib/estimate-setup.test.ts",
  "src/lib/estimate-number.test.ts",
  "src/lib/request-ddl.test.ts",
  "src/lib/field-job-open-core.test.ts",
  "src/lib/accept-estimate.test.ts",
  "src/lib/estimate-to-job.test.ts",
  "src/lib/accepted-estimate-lock.test.ts",
  "src/lib/won-estimate-lock.test.ts",
  "src/lib/estimate-sections-paste.test.ts",
  "src/lib/estimate-reorder.test.ts",
  "src/lib/estimate-sections-bulk.test.ts",
  "src/lib/estimate-section-remove.test.ts",
  "src/lib/estimate-section-lock.test.ts",
  "src/lib/schema-probe.test.ts",
  "src/lib/section-schedule-core.test.ts",
  "src/lib/new-estimate-flow.test.ts",
  "src/lib/estimate-due.test.ts",
  "src/lib/sample-estimate-defaults.test.ts",
  "src/lib/catalog-sample.test.ts",
  "src/lib/shop-catalog-core.test.ts",
  "src/lib/catalog-duplicate.test.ts",
  "src/lib/part-types-core.test.ts",
  "src/lib/catalog-editor.test.ts",
  "src/lib/catalog-price-drift.test.ts",
  "src/lib/kit-price.test.ts",
  "src/lib/hour-types-core.test.ts",
  "src/lib/parts-labor.test.ts",
  "src/lib/section-line-qty.test.ts",
  "src/lib/section-line-scroll.test.ts",
  "src/lib/section-header-field.test.ts",
  "src/lib/section-prices.test.ts",
  "src/lib/section-clone.test.ts",
  "src/lib/estimate-clone.test.ts",
  "src/lib/hour-labor.test.ts",
  "src/lib/management.test.ts",
  "src/lib/cost-blocks-core.test.ts",
  "src/lib/auth/step-up.test.ts",
  "src/lib/material-draft.test.ts",
  "src/lib/material-summary.test.ts",
  "src/lib/misc-allowance.test.ts",
  "src/lib/sheet-math.test.ts",
  "src/lib/catalog-line-hours.test.ts",
  "src/lib/line-description.test.ts",
  "src/lib/math-invariants.test.ts",
  "src/lib/tab-code.test.ts",
  "src/lib/tab-item-description.test.ts",
  "src/lib/list-tabs-core.test.ts",
  "src/lib/line-hours-core.test.ts",
  "src/lib/job-scope.test.ts",
  "src/lib/mail/mail.test.ts",
  "src/lib/mail/settings.test.ts",
  "src/lib/mail/row-security.test.ts",
  "src/lib/mail/ms-graph.test.ts",
  "src/lib/mail/relay.test.ts",
  "src/lib/mail/cf-routing.test.ts",
  "src/lib/mail/providers.test.ts",
  "src/lib/mail/tls-pin.test.ts",
  "src/lib/me-links.test.ts",
  "src/lib/me-tabs.test.ts",
  "src/lib/mail-network.test.ts",
  "src/lib/job-explorer.test.ts",
  "src/lib/job-file-guard.test.ts",
  "src/lib/file-browser-core.test.ts",
  "src/lib/folder-trash-core.test.ts",
  "src/lib/receipt-wait.test.ts",
  "src/lib/crm-core.test.ts",
  "src/lib/part-lists-core.test.ts",
  "src/lib/pid-core.test.ts",
  "src/lib/pid-cards.test.ts",
  "src/lib/split-pane.test.ts",
  "src/lib/page-split-core.test.ts",
  "src/lib/pane-embed-core.test.ts",
  "src/lib/page-split-picks.test.ts",
  "src/lib/desktop-style.test.ts",
  "src/lib/nav-menu.test.ts",
  "src/lib/cost-codes-core.test.ts",
  "src/lib/cost-code-groups.test.ts",
  "src/lib/accounting-core.test.ts",
  "src/lib/accounting-books-core.test.ts",
  "src/lib/accounting-progress-core.test.ts",
  "src/lib/accounting-tax-core.test.ts",
  "src/lib/accounting-import-core.test.ts",
  "src/lib/qbo-export-zip.test.ts",
  "src/lib/shared-import-core.test.ts",
  "src/lib/estimating-workbook-core.test.ts",
  "src/lib/parity/workbook-parity.test.ts",
  "src/lib/estimating-workbook.test.ts",
  "src/lib/bid-points-core.test.ts",
  "src/lib/bid-points-run.test.ts",
  "src/lib/estimating-preview-cache.test.ts",
  "src/lib/estimating-commit-loop.test.ts",
  "src/lib/estimating-desk-follow.test.ts",
  "src/lib/gvoss-assembly.test.ts",
  "src/lib/part-price-sources.test.ts",
  "src/lib/import-worker-core.test.ts",
  "src/lib/part-match.test.ts",
  "src/lib/estimating-sheet-picker.test.ts",
  "src/lib/import-connect-core.test.ts",
  ...connectorTests(),
  "src/lib/industry-seeds-core.test.ts",
  "src/lib/accounting-defaults.test.ts",
  "src/lib/demo/demo.test.ts",
  "src/lib/db-diagnostics-core.test.ts",
  "src/lib/deploys-core.test.ts",
  "src/lib/coder-desk-core.test.ts",
  "src/lib/coder-task-rollup.test.ts",
  "src/lib/coder-risk-core.test.ts",
  "src/lib/owner-gates-core.test.ts",
  "src/lib/coder-autonomy-core.test.ts",
  "src/lib/coder-review-core.test.ts",
  "src/lib/lab-gpu-core.test.ts",
  "src/lib/coder-skills-scan.test.ts",
  "src/lib/pipeline-core.test.ts",
  "src/lib/pipeline-history-core.test.ts",
  "src/lib/guest-membership-core.test.ts",
  "src/lib/pipeline-live-core.test.ts",
  "src/lib/pipeline-live-ci.test.ts",
  "src/lib/pipeline-live-poll.test.ts",
  "src/lib/pipeline-runner-refresh.test.ts",
  "src/lib/pipeline-runners.test.ts",
  "src/lib/pipeline-runner-feed.test.ts",
  "src/lib/theme.test.ts",
  "src/lib/theme-cvd.test.ts",
  "src/lib/status-color-lint.test.ts",
  "src/lib/install-ops.test.ts",
  "src/lib/health-access.test.ts",
  "src/lib/diagnostics-addons.test.ts",
  "src/lib/dependencies/registry.test.ts",
  "src/lib/dependencies/effect.test.ts",
  "src/lib/dependencies/office.test.ts",
  "src/lib/dependencies/gate.test.ts",
  "src/lib/dependencies/server-fn-map.test.ts",
  "src/lib/dependencies/store.test.ts",
  "src/lib/rack-fault.test.ts",
  "src/lib/windows-core.test.ts",
  "src/lib/windows-recover-core.test.ts",
  "src/lib/windows-tunnel-core.test.ts",
  "src/lib/windows-split-core.test.ts",
  "src/lib/directory-import-core.test.ts",
  "src/lib/e2e-fixes.test.ts",
  "src/lib/e2e-round2.test.ts",
  "src/lib/job-shop-cross.test.ts",
  "src/lib/office-locations.test.ts",
  "src/lib/company-archive.test.ts",
  "src/lib/company-archive-registry.test.ts",
  "src/lib/office-reach.test.ts",
  "src/lib/office-prefetch.test.ts",
  "src/lib/office-direct.test.ts",
  "src/lib/office-close-return.test.ts",
  "src/lib/time-zones.test.ts",
  "src/lib/approvals-core.test.ts",
  "src/lib/approvals-no-accounting.test.ts",
  "src/lib/estimate-signoff-core.test.ts",
  "src/lib/contract-review-core.test.ts",
  "src/lib/contract-review-file.test.ts",
  "src/lib/contract-review-form.test.ts",
  "src/lib/contract-review-live.test.ts",
  "src/lib/job-materials-core.test.ts",
  "src/lib/job-materials-tab.test.ts",
  "src/lib/job-financials-core.test.ts",
  "src/lib/job-favorites-core.test.ts",
  "src/lib/job-header.test.ts",
  "src/lib/module-status.test.ts",
  "src/lib/merit-core.test.ts",
  "src/lib/merit.test.ts",
  "src/lib/ice-core.test.ts",
  "src/lib/rtc-core.test.ts",
  "src/lib/chat-signals-core.test.ts",
  "src/lib/call-phone-ring-core.test.ts",
  "src/lib/chat-channels-core.test.ts",
  "src/lib/chat-stage2-core.test.ts",
  "src/lib/chat-live-core.test.ts",
  "src/lib/storage-volumes-core.test.ts",
  "src/lib/storage-volume-retire.test.ts",
  "src/lib/module-file-volumes.test.ts",
  "src/lib/file-expiry.test.ts",
  "src/lib/engineering/volume-shop.test.ts",
  "src/lib/manufacturing/manufacturing.test.ts",
  "src/lib/manufacturing/work-order.test.ts",
  "src/lib/manufacturing/bom.test.ts",
  "src/lib/manufacturing/routing.test.ts",
  "src/lib/manufacturing/ul.test.ts",
  "src/lib/manufacturing/qc.test.ts",
  "src/lib/manufacturing/notify.test.ts",
  "src/lib/manufacturing/receiving.test.ts",
  "src/lib/manufacturing/supply.test.ts",
  "src/lib/manufacturing/row-security.test.ts",
  "src/lib/manufacturing/shipping.test.ts",
  "src/lib/manufacturing/m12-e2e.test.ts",
  "src/lib/engineering/engineering.test.ts",
  "src/lib/engineering/store.test.ts",
  "src/lib/engineering/shop-person.test.ts",
  "src/lib/engineering/vault-browser.test.ts",
  "src/lib/engineering/checkout-name.test.ts",
  "src/lib/engineering/file-type.test.ts",
  "src/lib/engineering/workflow.test.ts",
  "src/lib/engineering/vault-followup.test.ts",
  "src/lib/engineering/engineering-desk.test.ts",
  "src/lib/engineering/add-batch.test.ts",
  "src/lib/engineering/desk-tabs.test.ts",
  "src/lib/engineering/vault-library-nav.test.ts",
  "src/lib/engineering/drawing-tree.test.ts",
  "src/lib/ui/tree.test.ts",
  "src/lib/ui/context-menu.test.ts",
  "src/lib/link-cubby-core.test.ts",
  "src/lib/company-map-core.test.ts",
  "src/lib/company-map-favorites.test.ts",
  "src/lib/shop-switch-core.test.ts",
  "src/lib/family-samples/family-samples.test.ts",
  "src/lib/company-map-view.test.ts",
  "src/lib/company-map-traccar.test.ts",
  "packages/globe/src/landmarks.test.ts",
  "packages/module-host/src/index.test.ts",
  "src/lib/link-cubby-targets-core.test.ts",
  "src/lib/ui/dialog.test.ts",
  "src/lib/ui/bulk-confirm.test.ts",
  "src/lib/ui/pane-frame.test.ts",
  "src/lib/engineering/load-seed.test.ts",
  "src/lib/engineering/dxf-diff.test.ts",
  "src/lib/engineering/preview.test.ts",
  "src/lib/engineering/dxf-sanitize.test.ts",
  "src/lib/engineering/webgl-support.test.ts",
  "src/lib/engineering/dxf-flat.test.ts",
  "src/lib/engineering/dxf-extents.test.ts",
  "src/lib/engineering/dxf-paper.test.ts",
  "src/lib/engineering/viewer-height.test.ts",
  "src/lib/engineering/viewer-zoom.test.ts",
  "src/lib/engineering/layer-visibility.test.ts",
  "src/lib/engineering/compare-zoom.test.ts",
  "src/lib/engineering/dxf-compare.test.ts",
  "src/lib/engineering/compare-pick.test.ts",
  "src/lib/engineering/compare-protocol.test.ts",
  "src/lib/software-core.test.ts",
  "src/lib/volume-environment.test.ts",
  "src/lib/volume-coverage.test.ts",
  "src/lib/engineering/structure.test.ts",
  "src/lib/engineering/import.test.ts",
  "src/lib/engineering/title-block.test.ts",
  "src/lib/engineering/rls.test.ts",
  "src/lib/engineering/markup.test.ts",
  "src/lib/engineering/markup-shapes.test.ts",
  "src/lib/storage-usage-core.test.ts",
  "src/lib/storage-volume-jobs-core.test.ts",
  "src/lib/job-file-move-core.test.ts",
  "src/lib/recruit-core.test.ts",
  "src/lib/recruit-ats-core.test.ts",
  "src/lib/careers-core.test.ts",
  "src/lib/job-feed-core.test.ts",
  "src/lib/job-feed-board-jobs.test.ts",
  "src/lib/careers-board.test.ts",
  "src/lib/careers-public.test.ts",
  "src/lib/seeker/seeker-core.test.ts",
  "src/lib/seeker/profile-core.test.ts",
  "src/lib/seeker-resume-core.test.ts",
  "src/lib/talent-core.test.ts",
  "src/lib/talent-contact-core.test.ts",
  "src/lib/recruit-mail-core.test.ts",
  "src/lib/time-sheet-layout.test.ts",
  "src/lib/time-flow.test.ts",
  "src/lib/time-week.test.ts",
  "src/lib/time-weekend.test.ts",
  "src/lib/time-shop.test.ts",
  "src/lib/file-b64.test.ts",
  "src/lib/owner-core.test.ts",
  "src/lib/user-flags.test.ts",
  "src/lib/setup-interview-core.test.ts",
  "src/lib/auth/passkey-policy-core.test.ts",
  "src/lib/auth/passkey-signin-core.test.ts",
  "src/lib/test-shop.test.ts",
  "src/lib/system-mail-core.test.ts",
  "src/lib/alerts-core.test.ts",
  "src/lib/lan-only-core.test.ts",
  "src/lib/system-mail-secret.test.ts",
  "src/lib/auth/reset-core.test.ts",
  "src/lib/auth/password-match.test.ts",
  "src/lib/auth/invite-core.test.ts",
  "src/lib/people-roster.test.ts",
  "src/lib/roster-find.test.ts",
  "src/lib/supervisor-options.test.ts",
  "src/lib/auth/mfa-methods-core.test.ts",
  "src/lib/auth/major-commit.test.ts",
  "src/lib/auth/major-import-gate.test.ts",
  "src/lib/auth/mfa-pass-core.test.ts",
  "src/lib/auth/mfa-lapse-core.test.ts",
  "src/lib/auth/auth-mode.test.ts",
  "src/lib/auth/auth-crawl.test.ts",
  "src/lib/auth/oauth-callback-path.test.ts",
  "src/lib/auth/oauth-state-isolation.test.ts",
  "src/lib/industry-demo.test.ts",
  "src/lib/industry-demo-leads.test.ts",
  "src/lib/accreditation-core.test.ts",
  "src/lib/logo-urls.test.ts",
  "src/lib/logo-store.test.ts",
  "src/lib/proposal-pages-core.test.ts",
  "src/lib/proposal-layout-core.test.ts",
  "src/lib/proposal-print-view.test.ts",
  "src/lib/proposal-notes.test.ts",
  "src/lib/section-images.test.ts",
  "src/lib/estimate-header-core.test.ts",
  "src/lib/estimate-finder-core.test.ts",
  "src/lib/estimate-list-core.test.ts",
  "src/lib/diag-display-core.test.ts",
  "src/lib/diag-cluster-view.test.ts",
  "src/lib/bar-scale-core.test.ts",
  "src/lib/weather-core.test.ts",
  "src/lib/cf-access.test.ts",
  "src/lib/ingress-core.test.ts",
  "src/lib/access-jwt.test.ts",
  "src/lib/admin-role-gate.test.ts",
  "src/lib/remote-gate.test.ts",
  "src/lib/recruit-scan.test.ts",
  "src/lib/clamd-core.test.ts",
  "src/lib/file-scan.test.ts",
  "src/lib/file-scan-guard.test.ts",
  "src/lib/knox-scan.test.ts",
  "src/lib/knox-shop.test.ts",
  "src/lib/telemetry-core.test.ts",
  "src/lib/config-registry.test.ts",
  "src/lib/writer-fault-core.test.ts",
  "src/lib/save-standard.test.ts",
  "src/lib/revisions-panel.test.ts",
  "src/lib/revision-proposal-core.test.ts",
  "src/lib/revision-hour-rates.test.ts",
  "src/lib/ai-limit.test.ts",
  "src/lib/ollama.test.ts",
  "src/lib/ai-speed.test.ts",
  "src/lib/ai-seal.test.ts",
  "src/lib/ai-chat-core.test.ts",
  "src/lib/ai-chat-flight.test.ts",
  "src/lib/grok-core.test.ts",
  "src/lib/grok-access.test.ts",
  "src/lib/demo-ai-caps.test.ts",
  "src/lib/ai-image-core.test.ts",
  "src/lib/ai-studio-core.test.ts",
  "src/lib/ai-chat-tools-core.test.ts",
  "src/lib/ai-vision.test.ts",
  "src/lib/document-shop.test.ts",
  "src/lib/gpu-lease.test.ts",
  "src/lib/gpu-fairness.test.ts",
  "src/lib/gpu-bid.test.ts",
  "src/lib/gpu-desk.test.ts",
  "src/lib/scorecards-core.test.ts",
  "src/lib/bid-scan-core.test.ts",
  "src/lib/ai-docs-core.test.ts",
  "src/lib/jobs-core.test.ts",
  "src/lib/cache-policy.test.ts",
  "src/lib/module-api.test.ts"
];

export function testConcurrency() {
  const raw = process.env.CROK_TEST_CONCURRENCY;
  if (raw != null && raw !== "") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error("CROK_TEST_CONCURRENCY must be a positive integer");
    }
    return n;
  }
  const avail = availableParallelism();
  const visible = cpus().length || 1;
  return Math.max(1, Math.min(8, Math.max(avail, visible)));
}

/**
 * @param {string[]} argv
 * @returns {string | null} shard spec `index/total`, or null
 */
export function shardFromArgv(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--shard" || arg === "--test-shard") {
      const value = argv[i + 1];
      if (!value) throw new Error(`${arg} needs N/M`);
      return value;
    }
    if (arg.startsWith("--shard=")) return arg.slice("--shard=".length);
    if (arg.startsWith("--test-shard=")) return arg.slice("--test-shard=".length);
  }
  return null;
}

/**
 * @param {string[]} argv
 * @returns {string[]}
 */
export function excludesFromArgv(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--exclude") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--exclude needs a path");
      out.push(value);
      i++;
      continue;
    }
    if (arg.startsWith("--exclude=")) {
      const value = arg.slice("--exclude=".length);
      if (!value) throw new Error("--exclude needs a path");
      out.push(value);
    }
  }
  return out;
}

/**
 * Drop files that have their own CI job. Shards are then taken from what remains,
 * so the shards still partition the list they are given.
 * @param {string[]} files
 * @param {string[]} excluded
 */
export function withoutExcluded(files, excluded) {
  if (excluded.length === 0) return files;
  const drop = new Set(excluded);
  for (const name of drop) {
    if (!files.includes(name)) throw new Error(`--exclude is not an app test: ${name}`);
  }
  return files.filter((file) => !drop.has(file));
}

const timingsPath = join(root, "scripts/test-shard-timings.json");

/**
 * Recorded file durations. Unknown files use defaultMs.
 * @param {string} [path]
 */
export function loadShardTimings(path = timingsPath) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const defaultMs = Number(raw.defaultMs);
  if (!Number.isFinite(defaultMs) || defaultMs < 0) throw new Error("test-shard-timings.json needs a non-negative defaultMs");
  const recorded = raw.files && typeof raw.files === "object" ? raw.files : {};
  return { defaultMs, files: recorded };
}

function parseShard(spec) {
  const match = /^(\d+)\/(\d+)$/.exec(spec);
  if (!match) throw new Error(`shard must look like 1/3, got ${spec}`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (total < 1 || index < 1 || index > total) throw new Error(`shard out of range: ${spec}`);
  return { index, total };
}

/**
 * Longest file first. Each file goes to the shard whose current total is smallest.
 * Equal totals take the lower shard index. Equal durations take the path that sorts first.
 * @param {string[]} files
 * @param {string} spec
 * @param {{ defaultMs: number, files: Record<string, number> }} [timings]
 */
export function filesForShard(files, spec, timings = loadShardTimings()) {
  const { index, total } = parseShard(spec);
  const weight = (file) => {
    const recorded = timings.files[file];
    return recorded == null ? timings.defaultMs : Number(recorded);
  };
  const ranked = [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  const bins = Array.from({ length: total }, () => ({ weight: 0, files: [] }));
  for (const file of ranked) {
    let best = 0;
    for (let i = 1; i < bins.length; i++) {
      if (bins[i].weight < bins[best].weight) best = i;
    }
    bins[best].files.push(file);
    bins[best].weight += weight(file);
  }
  return bins[index - 1].files;
}

/**
 * Fail when a file is absent from every shard or lands in more than one.
 * @param {string[]} files
 * @param {number} total
 * @param {{ defaultMs: number, files: Record<string, number> }} [timings]
 */
export function assertShardPartition(files, total, timings = loadShardTimings()) {
  const seen = new Map();
  for (let i = 1; i <= total; i++) {
    for (const file of filesForShard(files, `${i}/${total}`, timings)) {
      seen.set(file, (seen.get(file) ?? 0) + 1);
    }
  }
  const bad = files.filter((file) => seen.get(file) !== 1);
  const extra = [...seen.keys()].filter((file) => !files.includes(file));
  if (bad.length > 0 || extra.length > 0) {
    throw new Error(
      `test shards must run every file once: missing or duplicated ${bad.join(", ") || "none"}; unexpected ${extra.join(", ") || "none"}`,
    );
  }
}

function childEnv() {
  const env = { ...process.env };
  // Node's test runner stamps these onto a test process. A nested
  // `node --test` sees them and skips the file. Matched as strings so the
  // config registry does not record them as application settings.
  const skip = new Set(["NODE_TEST_CONTEXT", "NODE_CHANNEL_FD"]);
  for (const key of Object.keys(env)) {
    if (skip.has(key)) delete env[key];
  }
  return env;
}

function run(files, concurrency) {
  if (files.length === 0) return Promise.resolve(0);
  const args = [
    "--experimental-strip-types",
    "--import",
    register,
    "--test",
    `--test-concurrency=${concurrency}`,
    ...files,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: "inherit", cwd: root, env: childEnv() });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const shard = shardFromArgv(args);
  const excluded = excludesFromArgv(args);
  const concurrency = testConcurrency();
  const files = withoutExcluded([...scriptTests, ...srcTests], excluded);
  const chosen = shard ? filesForShard(files, shard) : files;
  if (shard) assertShardPartition(files, parseShard(shard).total);
  console.error(
    `test:app files ${chosen.length}/${files.length} concurrency ${concurrency}` +
      (shard ? ` shard ${shard}` : "") +
      (excluded.length ? ` exclude ${excluded.length}` : "") +
      ` cpus ${cpus().length} availableParallelism ${availableParallelism()}`,
  );
  const code = await run(chosen, concurrency);
  process.exit(code);
}
