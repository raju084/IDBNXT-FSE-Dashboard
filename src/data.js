import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_PATH = path.resolve(__dirname, '..', 'data', 'service-usage.json');

/**
 * Loads raw JSON records from disk.
 */
export function loadRawRecords(filePath = DEFAULT_DATA_PATH) {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected dataset JSON to be an array of records');
  }
  return parsed;
}

/**
 * Cleans and normalizes raw service usage records.
 * Handles:
 *  - Mixed-case service names (e.g. "Payments-API" -> "payments-api")
 *  - Exact duplicate (date, service) rows
 *  - Conflicting duplicate (date, service) rows (merged with warning)
 *  - Null or non-finite p95_ms values (preserved as null, excluded from latency averages)
 *  - Negative cost_usd values (nullified and excluded from cost totals)
 *  - Out-of-order dates (sorted chronologically by date, then service)
 */
export function cleanRecords(rawRecords) {
  const quality = {
    totalRawRows: rawRecords.length,
    normalizedCaseCount: 0,
    exactDuplicatesRemoved: 0,
    conflictingDuplicatesMerged: 0,
    nullLatencyCount: 0,
    negativeCostCount: 0,
    reorderedRows: false,
    issues: [],
  };

  const byKey = new Map();
  let prevDate = '';

  for (const row of rawRecords) {
    if (!row || typeof row.date !== 'string' || typeof row.service !== 'string') {
      continue;
    }

    const date = row.date.trim();
    if (prevDate && date < prevDate) {
      quality.reorderedRows = true;
    }
    prevDate = date;

    const rawService = row.service.trim();
    const service = rawService.toLowerCase();
    if (rawService !== service) {
      quality.normalizedCaseCount += 1;
      quality.issues.push(`Normalized service name "${rawService}" to "${service}" on ${date}.`);
    }

    const requests = Number.isFinite(row.requests) && row.requests >= 0 ? row.requests : 0;
    const errors = Number.isFinite(row.errors) && row.errors >= 0 ? row.errors : 0;

    let p95_ms = null;
    if (row.p95_ms === null || row.p95_ms === undefined || !Number.isFinite(row.p95_ms) || row.p95_ms < 0) {
      quality.nullLatencyCount += 1;
      quality.issues.push(`Missing/invalid p95_ms for ${service} on ${date}; excluded from latency average.`);
    } else {
      p95_ms = row.p95_ms;
    }

    let cost_usd = null;
    if (!Number.isFinite(row.cost_usd) || row.cost_usd < 0) {
      quality.negativeCostCount += 1;
      quality.issues.push(
        `Invalid negative cost_usd (${row.cost_usd}) for ${service} on ${date}; excluded from cost totals.`
      );
    } else {
      cost_usd = row.cost_usd;
    }

    const normalized = {
      date,
      service,
      region: typeof row.region === 'string' ? row.region.trim() : 'unknown',
      requests,
      errors,
      p95_ms,
      cost_usd,
    };

    const key = `${date}::${service}`;
    if (!byKey.has(key)) {
      byKey.set(key, normalized);
    } else {
      const existing = byKey.get(key);
      const isExactDuplicate =
        existing.region === normalized.region &&
        existing.requests === normalized.requests &&
        existing.errors === normalized.errors &&
        existing.p95_ms === normalized.p95_ms &&
        existing.cost_usd === normalized.cost_usd;

      if (isExactDuplicate) {
        quality.exactDuplicatesRemoved += 1;
        quality.issues.push(`Removed exact duplicate row for ${service} on ${date}.`);
      } else {
        quality.conflictingDuplicatesMerged += 1;
        const totalReqs = existing.requests + normalized.requests;
        const mergedLatency =
          existing.p95_ms !== null && normalized.p95_ms !== null
            ? Math.round(
                (existing.p95_ms * existing.requests + normalized.p95_ms * normalized.requests) /
                  Math.max(totalReqs, 1)
              )
            : existing.p95_ms ?? normalized.p95_ms;

        const mergedCost =
          existing.cost_usd !== null || normalized.cost_usd !== null
            ? Number(((existing.cost_usd ?? 0) + (normalized.cost_usd ?? 0)).toFixed(2))
            : null;

        byKey.set(key, {
          ...existing,
          requests: totalReqs,
          errors: existing.errors + normalized.errors,
          p95_ms: mergedLatency,
          cost_usd: mergedCost,
        });
        quality.issues.push(
          `Merged conflicting duplicate rows for ${service} on ${date} (after case normalization).`
        );
      }
    }
  }

  const records = Array.from(byKey.values()).sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.service.localeCompare(b.service);
  });

  return { records, quality };
}

/**
 * Filters cleaned records by service, date range, and free-text search query.
 */
export function filterRecords(records, { service = 'all', from = '', to = '', q = '' } = {}) {
  const normalizedService = service && service !== 'all' ? service.trim().toLowerCase() : '';
  const query = q ? q.trim().toLowerCase() : '';

  return records.filter((r) => {
    if (normalizedService && r.service !== normalizedService) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    if (query) {
      const hay = `${r.service} ${r.region} ${r.date}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

/**
 * Computes headline KPIs for a set of records.
 */
export function computeSummary(records) {
  let totalRequests = 0;
  let totalErrors = 0;
  let totalCost = 0;
  let costCount = 0;
  let latencySum = 0;
  let latencyCount = 0;

  for (const r of records) {
    totalRequests += r.requests;
    totalErrors += r.errors;
    if (r.cost_usd !== null) {
      totalCost += r.cost_usd;
      costCount += 1;
    }
    if (r.p95_ms !== null) {
      latencySum += r.p95_ms;
      latencyCount += 1;
    }
  }

  const errorRatePct = totalRequests > 0 ? (totalErrors / totalRequests) * 100 : 0;
  const avgP95Ms = latencyCount > 0 ? latencySum / latencyCount : null;

  return {
    totalRequests,
    totalErrors,
    errorRatePct: Number(errorRatePct.toFixed(2)),
    avgP95Ms: avgP95Ms !== null ? Math.round(avgP95Ms) : null,
    totalCostUsd: Number(totalCost.toFixed(2)),
    recordCount: records.length,
    costRecordCount: costCount,
    latencyRecordCount: latencyCount,
  };
}

/**
 * Computes per-service breakdown and detects degrading trends
 * by comparing the recent 7-day window against the earlier baseline.
 */
export function computeServiceStats(records) {
  const grouped = new Map();

  for (const r of records) {
    if (!grouped.has(r.service)) {
      grouped.set(r.service, []);
    }
    grouped.get(r.service).push(r);
  }

  const services = [];
  for (const [service, rows] of grouped.entries()) {
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const summary = computeSummary(rows);
    const region = rows[0]?.region ?? 'unknown';

    // Split into baseline vs recent window (last 7 days if >= 10 days, else second half)
    const splitIdx = rows.length >= 10 ? rows.length - 7 : Math.floor(rows.length / 2);
    const baselineRows = rows.slice(0, splitIdx);
    const recentRows = rows.slice(splitIdx);

    const baseline = computeSummary(baselineRows);
    const recent = computeSummary(recentRows);

    const errorDeltaRatio =
      baseline.errorRatePct > 0
        ? (recent.errorRatePct - baseline.errorRatePct) / baseline.errorRatePct
        : 0;

    const latencyDeltaRatio =
      baseline.avgP95Ms && recent.avgP95Ms
        ? (recent.avgP95Ms - baseline.avgP95Ms) / baseline.avgP95Ms
        : 0;

    let status = 'healthy';
    const reasons = [];

    if (
      (errorDeltaRatio >= 0.5 && recent.errorRatePct >= 1.0) ||
      (latencyDeltaRatio >= 0.5 && (recent.avgP95Ms ?? 0) >= 250)
    ) {
      status = 'degrading';
      if (errorDeltaRatio >= 0.5 && recent.errorRatePct >= 1.0) {
        reasons.push(
          `Error rate rose from ${baseline.errorRatePct}% to ${recent.errorRatePct}% (+${Math.round(
            errorDeltaRatio * 100
          )}%)`
        );
      }
      if (latencyDeltaRatio >= 0.5 && (recent.avgP95Ms ?? 0) >= 250) {
        reasons.push(
          `p95 latency rose from ${baseline.avgP95Ms}ms to ${recent.avgP95Ms}ms (+${Math.round(
            latencyDeltaRatio * 100
          )}%)`
        );
      }
    } else if (summary.errorRatePct >= 1.5 || (summary.avgP95Ms ?? 0) >= 800) {
      status = 'watch';
      if (summary.errorRatePct >= 1.5) {
        reasons.push(`Elevated error rate (${summary.errorRatePct}%)`);
      }
      if ((summary.avgP95Ms ?? 0) >= 800) {
        reasons.push(`High baseline p95 latency (${summary.avgP95Ms}ms)`);
      }
    }

    services.push({
      service,
      region,
      days: rows.length,
      ...summary,
      recentErrorRatePct: recent.errorRatePct,
      baselineErrorRatePct: baseline.errorRatePct,
      recentAvgP95Ms: recent.avgP95Ms,
      baselineAvgP95Ms: baseline.avgP95Ms,
      status,
      reasons,
    });
  }

  // Sort: degrading first, then watch, then by total cost desc
  const rank = { degrading: 0, watch: 1, healthy: 2 };
  services.sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
    return b.totalCostUsd - a.totalCostUsd;
  });

  return services;
}

/**
 * Aggregates records by date for time-series charts.
 */
export function computeDailySeries(records) {
  const byDate = new Map();
  for (const r of records) {
    if (!byDate.has(r.date)) {
      byDate.set(r.date, []);
    }
    byDate.get(r.date).push(r);
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rows]) => ({
      date,
      ...computeSummary(rows),
    }));
}
