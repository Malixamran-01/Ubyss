# Production monitoring and testing

Local remains the default and has no subscription restrictions. Organisation owners can open **Settings → Operations** on either edition. The view refreshes every 30 seconds. It counts completed production root tasks over the last 24 hours, excludes editor tests and child runs, and reports execution time at the 95th percentile. Cancellations are excluded. Held tasks are a current count. A dash means no timing sample. Service warnings identify a missing worker heartbeat, repeated unresolved errors, failing log deliveries and missed backups. Cloud also checks subscription sync and missing task usage records.

## Probes and deployment gate

- GET /v1/live checks the process without touching PostgreSQL. Use this for liveness.
- GET /v1/ready checks the migration ledger with a three-second timeout. A failed check returns 503. Worker capacity is monitored separately so owners can still recover through the API.
- GET /v1/health preserves the original database health contract.
- GET /v1/org/operations requires organisation management permission. It never returns raw error messages, workspace names or other organisations' counts.
- GET /metrics is server-wide. It stays off without UBYSS_METRICS_TOKEN. Use a distinct random secret. Never put credentials in URLs. Limit network access to the collector.

Run `node scripts/check-production.mjs https://your-server.example` against a trusted deployment. The command only reads probes. With UBYSS_METRICS_TOKEN in its environment it also checks worker capacity, queue age, backup state and Cloud reconciliation. Set CHECK_EDITION to local or cloud to reject a wrong deployment. CHECK_SAMPLES accepts 1–100 and limits concurrency to four. This measures readiness latency, not workflow throughput. A failing gate exits with status 1. Keep a separate external uptime check for loss of the entire host.

## Optional Docker monitoring

Export UBYSS_METRICS_TOKEN into the Compose environment. Use a Compose version supporting environment-backed secrets. Add the monitoring overlay to your existing Compose files on every deployment.

```sh
docker compose -f compose.yaml -f compose.monitoring.yaml up -d --build
```

Prometheus binds to 127.0.0.1 on port 9090 by default. Change UBYSS_MONITOR_PORT to avoid a conflict. Use a secure tunnel for remote access. Check Targets for the Ubyss API, then Alerts. Metrics are sampled every 30 seconds and retained for up to 15 days or 2 GB. The collector discovers API replicas by Docker DNS. Database aggregates repeat across replicas, so use max for those series. Sum request rates across processes. No path, user ID, task payload or organisation name is used as a request label. Database samples are shared for ten seconds per server process.

For delivery, export UBYSS_ALERT_WEBHOOK as a private HTTPS receiver for the Alertmanager webhook format and include `-f compose.alerting.yaml` after the monitoring overlay. Without it alerts are visible only in Prometheus. The receiver gets grouped alerts and recovery notices. Protect the endpoint as a secret. The included stack runs on one host. Use an independent collector and receiver for host-level outages.

## Responding to alerts

| Signal | First check |
| --- | --- |
| API unavailable or no worker for two minutes | Compare live with ready, check the database, scrape credentials and worker containers. |
| HTTP errors above 5% or p95 above 2 seconds | Inspect Feedback and recent releases. Both thresholds require at least 20 requests per five minutes. |
| Ready queue older than two minutes | Check worker heartbeats and leases. Scheduled waits and capacity holds are separate. |
| Repeated errors or failed delivery | Check Settings → Feedback and Operations. Verify the receiver before retrying. |
| Missed backup, failed verification or snapshot older than 36 hours | Follow the [recovery drill](recovery.md). The recovery overlay sets UBYSS_RECOVERY_EXPECTED. Local legacy dumps are separate. |
| Unmatched usage or missing entitlements | Check Plan and usage and migration status. Reconcile only the affected organisation. |
| Delayed billing, failed sync or review required | Follow the [billing runbook](billing.md). Check provider status before resubmitting changes. |
| Pending file deletes | Inspect storage availability and retry counts. Keep referenced objects intact. |

Tune the initial thresholds in [alerts.yml](../deploy/alerts.yml) after observing normal workload. See [Prometheus instrumentation practices](https://prometheus.io/docs/practices/instrumentation/) and [alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/).

## Regression drills

Use disposable test environments without production credentials. Build web and desktop first. Run `npx playwright test editions.spec.ts --project=light` and `node --import tsx e2e/editions-desktop.ts` with UBYSS_EDITION=local and then cloud. Set E2E_PADDLE=1 for simulated billing and E2E_RECOVERY_FIXTURE=1 to exercise a failed backup. The desktop runner creates and removes a separate profile. No external charge or backup is performed.

Run `docker run --rm -v "$PWD/deploy:/cfg:ro" -w /cfg --entrypoint /bin/promtool prom/prometheus:v3.5.0 test rules alerts.test.yml` to verify firing delays and recovery. CI runs alert checks and both browser editions. Desktop verification requires an interactive session.
