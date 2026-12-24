# Cloud subscriptions

Local is the default. Local ignores Paddle configuration, starts no billing worker and applies no subscription quotas. Cloud starts on Free. Workspace budgets, upload safety limits and external model costs still apply.

## Configure a sandbox

1. Use a separate Cloud test database. Run the normal server startup migrations through 0063. Keep the sandbox and live accounts, keys, webhook secrets, prices and databases separate.
2. Create monthly recurring prices in Paddle. Plus has quantity one. Team is priced per seat with a minimum quantity of three and maximum of 500. Optional storage is sold in 50 GB units, up to 20. Use the same currency and interval. Use automatic collection without trials. The configured prices determine charges. Set the matching quantity restrictions in Paddle.
3. Serve [the payment page](../deploy/paddle-checkout.html) on a dedicated HTTPS origin with the public sandbox client token substituted for REPLACE_WITH_CLIENT_TOKEN. Keep secret keys off this page. Register it as the [default payment link](https://developer.paddle.com/build/transactions/pass-transaction-checkout/) in Paddle. The transaction ID in the checkout URL opens the existing transaction.
4. Configure a [signed notification destination](https://developer.paddle.com/webhooks/about/signature-verification/) at `https://YOUR_SERVER/v1/billing/paddle`. Preserve the original JSON bytes. Subscribe to subscription lifecycle events, transaction completion, cancellation and payment failure, and adjustment creation and updates. Keep the server clock synchronized.
5. Set the variables below using deployment secrets and recreate the services. Grant the API key transaction and subscription read/write permissions. Leave optional price IDs blank to hide those options.

```ini
UBYSS_EDITION=cloud
UBYSS_PADDLE_ENV=sandbox
UBYSS_PADDLE_KEY=
UBYSS_PADDLE_SECRET=
UBYSS_PADDLE_PLUS=
UBYSS_PADDLE_TEAM=
UBYSS_PADDLE_STORAGE=
UBYSS_PADDLE_CHECKOUT=true
```

The secret is the notification destination secret. Use the actual recurring price IDs, starting with pri_. Without the API key, Cloud billing is off. To pause sales while keeping renewals and cancellation processing, set UBYSS_PADDLE_CHECKOUT=false and keep credentials configured. Previously issued payment links may remain usable. Cancel outstanding transactions in Paddle as needed.

## What owners see

Settings → Plan and usage shows the organisation's subscription. Preparing checkout creates one pending transaction. Follow the link to review pricing and complete payment in Paddle. Return to Ubyss and check payment status if confirmation is delayed. Discarding an incomplete checkout cancels its transaction. The service checks the saved transaction, random intent, purchased items, customer and subscription before granting capacity.

The purchasing owner can [preview plan changes](https://developer.paddle.com/api-reference/subscriptions/preview-subscription-update/) and confirm immediate proration. The server checks the quote again before submission. Changes take effect immediately, including seat and storage reductions. Cancellation schedules a return to Free at the period end. The purchasing owner can undo scheduled cancellation and use the [subscription payment update](https://developer.paddle.com/api-reference/subscriptions/get-subscription-update-payment-method-transaction/). Resolve purchasing-owner transfers through support. There is no customer-wide portal link or access through workflow tokens.

A past-due subscription has a seven-day grace period from the first observed overdue state, bounded by the provider update time. During an outage, active allowances expire seven days past the last verified paid period or at scheduled cancellation, whichever is earlier. Paused and canceled accounts use Free allowances. Existing data and members remain. Growth beyond effective limits is blocked.

## Operations

Events are deduplicated and processed from PostgreSQL. The worker retrieves current provider state, so replaying an older event does not restore an older plan. Active accounts reconcile daily. Incomplete checkouts are checked more often. Failed events back off and enter review after six attempts. Adjustments go directly to review. Investigate refunds, disputes and unresolved deliveries in Paddle using the event ID. Check the subscription separately before changing access. A partial refund alone does not end service.

```sql
select event_id, kind, received, attempts from billing_events where state='review' order by received;
select org_id, status, failures, next_sync from billing_accounts where failures>0;
```

Review billing_history for owner actions and verified transitions. Restrict access to billing tables. Monitor queue age, retention and sync failures. After database recovery, disable new checkouts, reconcile with Paddle and review transactions made after the snapshot before reopening sales.

## Launch gate

Run the editions browser test with E2E_PADDLE=1 and UBYSS_EDITION=cloud for a simulated purchase. Repeat without UBYSS_EDITION for Local. The fixture intercepts Paddle requests only inside the disposable test server. Before enabling live sales, complete a real sandbox checkout on the approved domain, exercise failed renewal and cancellation, confirm actual webhook delivery and compare invoices with the preview. Use separate live configuration and the live public client token after approval.
