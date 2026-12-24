# Indexer runbook

Triage card: [`runbook-triage-card.md`](runbook-triage-card.md) — one entry per trigger, first command included.

Alerts fired by `.github/workflows/stale-check.yml` polling `GET /api/health`
at minute 17 every two hours (issue #90). Owner: **the on-call
merchant-platform engineer**. For security-related escalation, contact
[security@accensa.dev](mailto:security@accensa.dev) or use the direct-message
route in [SECURITY.md](../SECURITY.md#reporting-a-vulnerability).

`/api/health` is public and returns only `{ status }`, the worst status across
all merchants, with a `503` when it is `critical`. The figures (`lagLedgers`,
`ageMs`, `reasons`) are on the merchant dashboard, which reads
`/api/health/details` for the signed-in merchant; across all merchants, query
`sync_state`. If the check itself fails, the cause is in the Vercel function log.

## `skippedLedgers > 0` — data permanently lost (incident, not a warning)

**What fired:** a sync response carried `skippedLedgers` > 0. The cursor fell
outside the Soroban RPC `getEvents` retention window (~121,000 ledgers on
testnet, ~a week) before catching up, so the transfers in the gap were never
seen and **no later run can reach them**.

**Check:** the failing sync run's log for the ledger range; the dashboard or
`sync_state` for current lag; which merchant(s).

**Do:**

1. Declare an incident. Payment records are the product; a gap is missing revenue rows.
2. Stop the bleeding — get the cursor advancing again (see "excessive lag").
3. Recovery of the lost ledgers: **there is none from Soroban RPC.** Options,
   in order of preference: reconstruct the affected transfers from Horizon
   (`/accounts/{merchant}/payments` over the ledger-close time range, matched
   back to `payments.tx_hash`); or, if Horizon retention has also passed,
   **accept the loss** and annotate the affected period. The 2026-08 post-mortem
   answer for 207 ledgers was "gone for good" — do not imply otherwise to the merchant.

## Excessive cursor lag (`status: warn` / `critical`, not yet skipped)

**What fired:** `lagLedgers` crossed `SYNC_LAG_WARN_LEDGERS` (60k) or
`SYNC_LAG_CRITICAL_LEDGERS` (90k). Ledgers are not lost yet, but the margin to
RPC retention is shrinking. At ~5s/ledger, 90k lag is still ~29h of head-room.

**Check:** is `sync.yml` running and green? Are `SYNC_URL` / `CRON_SECRET`
valid? Is `drained: false` persisting (backlog outgrowing the paging budget)?

**Do:** `workflow_dispatch` `sync.yml` manually and watch it advance. If
`drained: false` persists across several runs, the one-invocation paging budget
(`PAGING_BUDGET_MS`) is too small for the backlog — run repeatedly / raise it
temporarily until caught up.

## No successful sync in N minutes (`SYNC_STALE_MS`, default 3h)

**What fired:** `sync_state.updated_at` is older than the threshold — the sync
is not running at all, the "it stopped and everything stayed green" failure.

**Check:** the `sync.yml` Actions history — is it still being scheduled? GitHub
drops scheduled workflows under load and after 60 days of repo inactivity.
Secrets expired? Vercel project paused?

**Do:** re-enable / re-dispatch `sync.yml`; renew secrets; if scheduling is
chronically unreliable, migrate to an external scheduler (see
[DEPLOYMENT.md's indexer-scheduling section](../DEPLOYMENT.md#indexer-scheduling--the-options-weighed)).

## Persistent `drained: false`

Same as "excessive lag" with `drained: false` — the backlog is growing faster
than one invocation clears it. Catch up with repeated manual runs, then
investigate why the backlog appeared (a long outage, or a merchant with a burst
of volume).
