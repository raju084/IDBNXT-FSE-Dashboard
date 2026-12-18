# Service Usage & Health — Morning Operations Dashboard

A lightweight Node.js (zero-dependency) API and dashboard designed for an operations lead's 10-minute morning check-in across 8 services and 30 days of usage data.

## Run with One Command

Requires **Node.js 20+** (built and verified on Node v22).

```bash
npm start
```

Then open [http://localhost:3000](http://localhost:3000).

## Run Tests

```bash
npm test
```

## What It Shows

- **Needs Attention Banner**: Automatically flags services whose recent 7-day error rate or p95 latency degraded significantly against their earlier baseline (for example, `search` spiking from ~0.6% errors / ~245ms p95 to ~2.8% errors / >1,000ms p95 in late October).
- **Decision KPIs**: Total requests & errors, overall error rate, average p95 latency, and total spend (USD).
- **Filters**: Filter by service, date range (`From` / `To` + `7d` / `14d` / `30d` presets), and free-text search (service, region, or date).
- **Daily Trend Chart & Service Breakdown**: Interactive SVG trend chart (Error Rate %, p95 Latency, Requests, Cost) and clickable service summary table.

## Data Rough Edges Handled

The raw `data/service-usage.json` file contains several real-world data issues, all handled in `src/data.js` and surfaced in the dashboard's **Data quality checks applied** panel:

1. **Mixed-case service name**: `2026-10-19` has `"Payments-API"` instead of `"payments-api"`. Normalized all service names to lowercase.
2. **Exact duplicate row**: `2026-10-12` has two identical `payments-api` rows. Deduplicated to avoid double-counting requests and cost.
3. **Conflicting duplicate after normalization**: `2026-10-19` ends up with two different `payments-api` rows (`95,398` requests and `588,035` requests — likely a mislabeled `web-gateway` row). Merged by summing volume/cost and weighted-averaging latency, while logging a clear data-quality warning.
4. **Null `p95_ms` values**: `2026-10-05` (`media-resize`) and `2026-10-15` (`auth-api`) have `p95_ms: null`. Preserved as `null` and excluded from latency averages instead of coercing to `0`.
5. **Negative `cost_usd`**: `2026-10-09` (`search`) has `cost_usd: -130.28`. Treated as invalid (`null`) and excluded from spend totals rather than silently subtracting from total cost.
6. **Out-of-order rows**: `2026-10-25` (`ledger`) appears after `2026-10-26` rows. Sorted all records chronologically by `date` and `service`.

## One Thing I'd Change

I would separate **conflicting duplicate handling** from automatic merging by quarantining suspicious rows (like the `2026-10-19` `Payments-API` row whose traffic/latency profile matches the missing `web-gateway` row for that day) into a dedicated review queue or letting the user toggle whether to include/exclude anomalous rows, rather than merging them into `payments-api` totals.
