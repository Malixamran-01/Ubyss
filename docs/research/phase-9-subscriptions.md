# Phase 9 research — subscriptions and editions

Decision brief for [Subscriptions and editions](../after-mvp.md#subscriptions-and-editions). These are recommendations for a pilot. Prices, limits and service commitments still need owner approval. The roadmap remains the source of product scope.

## What a customer buys

Sell managed execution, storage, availability and team capacity. Keep the workflow format, editor, Library, approvals, permissions, audit history, exports, Local Bridge and provider catalogue available across editions. An organisation pays once for all its workspaces. A person can belong to several organisations. The same desktop app can connect to a local server or a paid hosted one.

The clearest promise is **one submitted task, one run**. A scheduled NEFOL job can draft a caption, generate a photo, resize it, wait for approval and publish. It uses one run, even if the approval arrives next month. Each stored output counts once. Moving it to a folder, bookmarking it or creating another Library view adds no bytes. Provider charges still appear against their original steps. Starting a fresh variation uses a new run.

### How competitors shape the decision

| Approach | What the user can predict | Fit for Ubyss |
|---|---|---|
| [n8n executions](https://n8n.io/pricing/) | How often the workflow starts | Best primary measure. Long-running automation still needs resource safeguards. |
| [Make credits](https://www.make.com/en/pricing) | Cost once the number of module actions is known | Good internal cost detail. Branches, loops and retries make a pre-run allowance harder to explain. |
| [Activepieces](https://www.activepieces.com/pricing) | A monthly credit balance plus user limits, with unlimited flows on Free | Useful precedent for keeping workflow authoring open. Ubyss already has a separate money budget, so another credit currency adds friction. |
| Seats alone | Team size | Poor match for one owner running unattended jobs all day. Use seats to size Team. |

### Pilot offers to measure

| Capacity | Local | Cloud Free | Cloud Plus | Cloud Team |
|---|---|---|---|---|
| Monthly price to test in USD | No Ubyss service fee | 0 | 10 per organisation | 30 including 3 seats, 8 per additional seat |
| Members including owner | Admin policy | 1 | 1 | Purchased quantity |
| New root runs per month | Admin policy | 100 | 1,000 | 5,000 pooled |
| Simultaneous active roots | Admin policy | 1 | 3 | 10 |
| Hosted file pool | User storage | 200 MiB | 5 GB | 25 GB plus 5 GB per purchased seat |
| Largest file at pilot | Existing technical cap | 25 MiB | 50 MiB | 50 MiB |
| Active public links | Workspace policy | 20 | 100 | 500 |
| Models and connections | User supplied | User supplied | User supplied | User supplied and shared under existing permissions |
| Support | Documentation | Documentation | Email | Priority queue without a guaranteed SLA |

Keep connections and saved workflow definitions unmetered initially. Retain service rate limits and isolate hosted CPU, memory, fan-out, AI evaluation, Web requests and media processing. Do not include paid inference, GPU access or a shared provider key. If hosted inference is sold later, give it a separate prepaid balance. Allow connected drives on every plan. Consider a 50 GB add-on only once storage demand is measured.

These are experiment values, not estimates of willingness to pay. A single-seat Plus plan means a second workspace member requires Team. Test a two-member Plus cohort before freezing that boundary. An email approver without membership consumes no seat. Count owners, editors, runners and viewers consistently until a genuine approval-only role exists. Inviting someone never changes a bill automatically.

## Economics and vendor selection

Start a [Paddle domain review](https://www.paddle.com/help/start/account-verification/what-is-domain-verification) early. Confirm the selling entity, payout country, product use cases, payment methods, refund policy and underwriting directly. A supported customer country does not establish seller approval. No merchant approval or live payment was tested here.

| Provider | Evidence | Decision |
|---|---|---|
| [Paddle](https://www.paddle.com/pricing) | Standard 5% + $0.50, offers custom pricing discussions below $10 | First sandbox integration. Merchant of record, subscription changes and hosted customer management. |
| [Polar](https://polar.sh/resources/pricing) | New Starter accounts list 5% + $0.50, with international and payout fees to model separately | Second candidate if onboarding or developer experience is better. Do not use legacy Early Member pricing for a new organisation. |
| [Stripe Managed Payments](https://support.stripe.com/questions/stripe-managed-payments-pricing-and-payment-methods) | 3.5% in addition to applicable processing fees. [Eligibility](https://docs.stripe.com/payments/managed-payments/eligibility) varies. | Compare using the actual selling entity, card mix and subscription costs. Standard Stripe Billing is a different operating model. |

[R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/) lists a transition from $0.015 to $0.0185 per GB-month for new pay-as-you-go subscriptions from January 1, 2027 and existing subscriptions from March 15, 2027. Use the higher rate for planning. Class A operations cost $4.50 per million and Class B $0.36 per million. Direct R2 egress is free. App-server bandwidth, media conversion and backups still cost money.

Illustrative monthly unit economics at full storage use, decimal GB, one payment, no free allowance, ignoring tax, FX, disputes, refunds and add-ons. The final column is the **remaining** budget for all other variable costs at an illustrative 70% contribution margin.

| Example | Payment fee | File storage | Remaining per month | Remaining per included run at full usage |
|---|---:|---:|---:|---:|
| Draft $5 Plus, 5 GB, 1,000 runs | $0.75 | $0.0925 | $0.6575 | $0.000658 |
| $10 Plus, 5 GB, 1,000 runs | $1.00 | $0.0925 | $1.9075 | $0.001908 |
| $30 Team, 3 seats, 40 GB, 5,000 runs | $2.00 | $0.74 | $6.26 | $0.001252 |

Calculation per organisation = price × 0.30 − payment fee − storage. Subtract requests, worker time, database growth, logs, backup copies, support, refunds and free-tier subsidy before allocating the remainder to compute. At $5 the fixed charge alone consumes 10% of gross. Twelve $5 payments incur $9 in standard fees versus $3.50 on one $60 payment, before any discount. If $5 is important, test an annual offer. A standalone $5 add-on with 50 GB fully used leaves a negative $0.175 for other costs at that margin. Bundling it onto the same invoice changes the fixed-fee calculation.

For a full billing cycle measure median, p95 and p99 cost by workload and by organisation. Compare light automation, media-heavy runs, long approvals and high fan-out. Record worker CPU seconds, peak memory, database byte-days, file byte-days, requests and support minutes. Include failed jobs and abandoned uploads. Keep prompt contents out of billing telemetry. Reprice or revise the allowances if heavy users consistently exceed the envelope. No real production workload distribution was available for this calculation.

## Code findings and implementation boundaries

| Existing location | What has to change |
|---|---|
| [Server startup](../../apps/server/src/main.ts), [core startup](../../packages/core/src/ubyss.ts) | Parse UBYSS_EDITION once. Default local, reject unknown values. Pass edition through the server, core, schedulers and workers. Expose public capabilities to clients. A local installation needs no payment account, billing network call or billing secret. Require explicit cloud configuration in hosted deployment checks. |
| [Accounts](../../packages/core/src/accounts.ts), [auth routes](../../apps/server/src/routes/auth.ts) | Existing domain signup and some provisioning paths can use the first organisation. Cloud account creation must explicitly create the user's own organisation or join the invited one. Preserve local behaviour. Cover setup, createOrg, invite acceptance, SSO, embedded sign-in and reactivation. Limit free organisations per verified owner to avoid multiplying pools. |
| [Access](../../packages/core/src/access.ts) | Start with owner-only billing management using org:manage plus a user session. No billing through arbitrary workflow tools or API keys. Show aggregate usage to people who need it without exposing private workspace titles, payer details or invoices. |
| [Orchestrator](../../packages/core/src/orchestrator.ts), [budget](../../packages/core/src/budget.ts) | Charge a root in the transaction that inserts it and durably enqueues it. The separate child insert must inherit admission. Keep usage_ledger and budget_reservations for model costs. Apply the lower of plan and configured concurrency limits at admission and when releasing held work. |
| [File store](../../packages/core/src/file-store.ts), [files](../../packages/core/src/files.ts), [storage settings](../../packages/core/src/storage.ts) | The existing workspace lock and sum of file bytes cannot protect a shared organisation pool. Check destination before charging. Track server-managed and connected-drive bytes separately. Existing custom workspace caps remain optional subordinate limits. |
| [Upload routes](../../apps/server/src/routes/work.ts), [S3 client](../../packages/module-sdk/src/s3.ts) | The request parser buffers bodies, generated files are byte arrays and S3 reads return buffers. Keep the 50 MiB technical ceiling until the [multipart path](https://developers.cloudflare.com/r2/objects/upload-objects/), range downloads, preview limits and worker streaming pass load tests. |
| [Public links](../../packages/core/src/file-links.ts) | Both user-created and workflow-created links consume the organisation allowance. Count only live, unrevoked links. Reusing the same link consumes no new slot. Preserve workspace-level sharing restrictions. |
| [Settings](../../apps/web/src/features/settings/SettingsPage.tsx), [Spend and activity](../../apps/web/src/features/insights/InsightsPage.tsx) | Add Plan and usage to organisation settings. Keep model spend separate. Show exact reset dates, remaining runs, seats, storage destinations, current price and next payment. Local settings show disk and workspace controls without upsell. |

### Database and consistency

Use the next free [migration](../../packages/db/src/migrations.ts) after 0058. Keep migrations additive and compatible with PostgreSQL and PGlite. Never infer a paid plan from existing usage.

- **Plan versions and price mappings.** Immutable plan version, entitlement values, billing interval, currency, effective date and provider price IDs partitioned by sandbox and live environment. Store money in integer minor units and sizes in bigint bytes. Represent unlimited separately from zero. Preserve bounds for technical safety.
- **Subscriptions and effective entitlements.** Map a provider subscription to one organisation. Keep one active base plan per organisation, purchased seat quantity, add-ons, billing dates, scheduled change, grace deadline and a versioned local entitlement snapshot. Store temporary overrides separately with reason, author and expiry. A cloud cache miss must never become unlimited.
- **Checkout attempts and events.** Store server-issued intent ID, actor, organisation, expected items, expiry, provider transaction ID and outcome. Deduplicate provider events by environment, provider and event ID. Keep processing status, occurrence time, attempt count and last error. Limit retention of any personal event data.
- **Usage and reservations.** Unique event key per resource and operation, with usage counters by organisation, metric and period. Count current seats, live links and bytes as inventory. Only runs reset. Use monthly windows even on annual subscriptions, aligned to a stable UTC anchor and clamped to shorter months. Preserve consumed usage on upgrade. Use half-open periods. Keep charge records independent of task pruning.

Read effective limits in the same transaction as admission. Lock the relevant organisation counter, then any workspace counter in a consistent order. Apply a conditional increment only when used + held + requested fits. A duplicate operation returns the prior result. Rollback must release both the claim and increment. Do not hold database locks across provider calls. Periodically compare counters with source records and alert on drift.

### Accounting rules that need explicit tests

1. Count a successfully admitted production root once, including scheduled, webhook, form, channel, API and agent submissions. An accepted run that later fails still counts. An internal retry, resume, approval, loop or child does not. A deliberate new run does. Deduplicate incoming deliveries before allocation. For platform-caused failures issue an auditable credit. Give editor tests a separate bounded allowance. Measure evaluation batches, background jobs and code execution independently.
2. A waiting approval releases active compute capacity. Existing admitted work can finish after a plan limit is reached. At exhaustion block new starts, show the reset date and avoid continuous trigger retries. Record missed scheduled occurrences. Do not replay them automatically. Preserve approval inbox access.
3. Seat checks occur on activation under the organisation lock. Invitations disclose availability. If two people accept the last seat simultaneously, one succeeds and the other gets a clear owner action. Removing a member frees capacity without reducing purchased seats or creating an automatic refund.
4. Reserve file bytes before upload, write to an immutable staging key, verify actual size, then commit metadata and settle the reservation exactly once. Expire abandoned reservations and sweep staged orphans. Existing tombstones handle deletion retries. Charge unclaimed form uploads until claimed or removed. Never count the same claim twice. Include all server-owned files, not just items displayed in Library. Track database logs, knowledge indexes and other storage separately.
5. Existing connected drives remain selectable on all plans. Offer overflow only after an owner explicitly enables a named destination and the workspace is permitted to use it. No silent transfer to another provider. If no destination fits, stop the file-producing step with recovery choices and preserve already-created work. Check capacity before expensive generation where a useful bound exists.

## Paid lifecycle

Use a small adapter for checkout, subscription lookup, price-change preview, update, cancellation, customer management and verified event decoding. Only the adapter knows Paddle identifiers and payloads.

1. An owner chooses a plan. The server resolves the organisation from the authenticated request, validates quantities and approved price mappings, and creates a checkout intent. Repeated clicks reuse the pending intent. The UI shows confirmation pending after checkout. A browser redirect never grants access.
2. A dedicated webhook route verifies the [signature on the original request bytes](https://developer.paddle.com/webhooks/about/signature-verification/). Persist a deduplicated event before returning success within [Paddle's five-second window](https://developer.paddle.com/webhooks/about/respond-to-webhooks/). Return an error if persistence fails. Process asynchronously with bounded retries and a review queue.
3. Bind the subscription through the expected transaction, organisation and items. Lock the subscription, skip duplicate or stale events, fetch authoritative state on ambiguous ordering, and atomically update the mirror, entitlement snapshot, audit event and refresh notification. Reconcile daily and on demand following [Paddle's provisioning guidance](https://developer.paddle.com/build/subscriptions/provision-access-webhooks/). Use a durable queue independent of customer run allowances.
4. [Paddle reuses customer emails](https://developer.paddle.com/build/customers/create-update-customers/). One payer may own multiple organisations. Never route by email or customer ID alone. [Portal sessions](https://developer.paddle.com/build/customers/integrate-customer-portal/) are temporary and customer-scoped. Only grant a verified payer access to their own portal. Verify isolation for shared payers before offering portal shortcuts to other owners. Otherwise provide subscription-specific actions through the server.
5. [Preview and confirm seat and add-on changes](https://developer.paddle.com/build/subscriptions/add-remove-products-prices-addons/). Show immediate charge, renewal total and date. Submit the complete desired item set. Charge increases only with explicit confirmation. Recheck the quote if the underlying subscription changed. Schedule reductions for renewal where supported. Handle provider restrictions around past-due subscriptions and imminent renewal.

| Event | Ubyss behaviour proposed for the pilot |
|---|---|
| Paid and verified | Enable purchased capacity once. Refresh connected clients. |
| Cancellation scheduled | Keep access through the paid period. Display the effective date. |
| Past due | Display recovery action and retain access for a proposed seven-day payment grace. Do not restart grace on repeated events. |
| Paused, canceled or failed recovery | Apply the effective Free plan. Preserve existing data, recovery access and exports. Do not remove team members automatically. |
| Downgrade above capacity | No new net growth of affected resources. Give 30 days for cleanup and relocation. Then keep excess storage read-only. For excess seats, require owner resolution and restrict excess write access under a disclosed policy. No automatic file deletion. |
| Refund, dispute or inconsistent event | Reconcile the subscription and transaction separately. A partial refund alone does not imply cancellation. Route ambiguous cases to review. |
| Provider unavailable | Continue using the last verified state through its valid period and defined grace. Keep checkout pending. Surface degraded sync to operators. |

## Delivery gates

1. **Local compatibility and cloud onboarding.** Establish edition configuration, explicit organisation selection, free-plan assignment, permissions and migration dry runs. Existing installs preserve their storage paths, existing caps and file readability. New local installations can default to disk. There is no commercial local quota. Do not silently relocate database files.
2. **Shadow accounting.** Record would-be limits without blocking anyone. Test last-seat races, last-run races, duplicate starts, simultaneous uploads to different workspaces, quota reset boundaries, pruning, file cleanup and link expiry. Compare the ledger to actual records. Require zero unexplained differences.
3. **Cloud Free beta.** Show usage and enforce tested hard limits. Existing beta organisations get explicit transition allowances. Exercise owner, editor, viewer, private workspace, desktop, narrow layout, keyboard and screen reader paths. Check mixed old and new workers during deployment.
4. **Plus sandbox.** Cover payment success, abandonment, repeated checkout, duplicate and reordered events, invalid signatures, delayed entitlement delivery, provider downtime, failed renewal, recovery and cancellation. Verify the wrong organisation never receives access, including when the payer is the same.
5. **Team and add-ons.** Test seat pricing, invite races, SSO, failed prorations, add-on preservation, over-cap downgrades and billing-owner changes. Exercise a real backup restore and reconcile before enabling enforcement.
6. **Larger files and hybrid storage.** After streaming is proven, benchmark 250 MB and 1 GB end to end. For local-to-cloud storage, pair a specific cloud organisation via browser consent. Let the cloud service enforce quota and issue short-lived file operations. Keep bucket credentials on the hosted service. Test offline behaviour, disconnect and export before selling this separately.

For each release run TypeScript checks, core tests on PGlite and PostgreSQL, browser regression tests and desktop checks. Update the plugin reference and guides under the repository's CLAUDE.md rules. Roll out billing checkout and quota enforcement behind independent server switches. On rollback stop new checkouts first, continue receiving paid events and preserve all paid access records. Reconcile before re-enabling.

The first useful deliverable is a working shadow usage report for one organisation across multiple workspaces, with a reconciliation test and no live charges. That provides the evidence to choose actual prices before binding customers to them.
