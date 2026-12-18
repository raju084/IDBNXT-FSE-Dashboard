import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadRawRecords,
  cleanRecords,
  filterRecords,
  computeSummary,
  computeServiceStats,
} from '../src/data.js';
import { createAppServer } from '../src/server.js';

test('cleanRecords normalizes case, deduplicates, handles null latency and negative cost, and sorts', () => {
  const sample = [
    { date: '2026-10-02', service: 'auth-api', region: 'ap-south-1', requests: 100, errors: 1, p95_ms: 50, cost_usd: 10 },
    { date: '2026-10-01', service: 'Payments-API', region: 'ap-south-1', requests: 200, errors: 2, p95_ms: null, cost_usd: -25 },
    { date: '2026-10-01', service: 'auth-api', region: 'ap-south-1', requests: 100, errors: 1, p95_ms: 40, cost_usd: 12 },
    { date: '2026-10-01', service: 'auth-api', region: 'ap-south-1', requests: 100, errors: 1, p95_ms: 40, cost_usd: 12 },
  ];

  const { records, quality } = cleanRecords(sample);

  assert.equal(records.length, 3);
  assert.equal(quality.normalizedCaseCount, 1);
  assert.equal(quality.exactDuplicatesRemoved, 1);
  assert.equal(quality.nullLatencyCount, 1);
  assert.equal(quality.negativeCostCount, 1);
  assert.equal(quality.reorderedRows, true);

  // Sorted chronologically
  assert.equal(records[0].date, '2026-10-01');
  assert.equal(records[2].date, '2026-10-02');

  const payments = records.find((r) => r.service === 'payments-api');
  assert.ok(payments);
  assert.equal(payments.p95_ms, null);
  assert.equal(payments.cost_usd, null);

  // Summary excludes null p95_ms and null cost_usd instead of treating them as 0
  const summary = computeSummary(records);
  assert.equal(summary.totalRequests, 400);
  assert.equal(summary.totalErrors, 4);
  assert.equal(summary.avgP95Ms, 45); // (40 + 50) / 2
  assert.equal(summary.totalCostUsd, 22); // 12 + 10
});

test('real dataset flags search as degrading and cleans known anomalies', () => {
  const raw = loadRawRecords();
  const { records, quality } = cleanRecords(raw);

  assert.equal(quality.normalizedCaseCount, 1);
  assert.equal(quality.exactDuplicatesRemoved, 1);
  assert.equal(quality.conflictingDuplicatesMerged, 1);
  assert.equal(quality.nullLatencyCount, 2);
  assert.equal(quality.negativeCostCount, 1);
  assert.equal(quality.reorderedRows, true);

  const stats = computeServiceStats(records);
  const search = stats.find((s) => s.service === 'search');
  assert.ok(search);
  assert.equal(search.status, 'degrading');
  assert.ok(search.reasons.length >= 1);
});

test('filterRecords filters by service, date range, and search query', () => {
  const raw = loadRawRecords();
  const { records } = cleanRecords(raw);

  const onlySearch = filterRecords(records, { service: 'search', from: '2026-10-25', to: '2026-10-30' });
  assert.equal(onlySearch.length, 6);
  assert.ok(onlySearch.every((r) => r.service === 'search' && r.date >= '2026-10-25'));

  const byRegion = filterRecords(records, { q: 'eu-west-1' });
  assert.ok(byRegion.length > 0);
  assert.ok(byRegion.every((r) => r.region === 'eu-west-1'));
});

test('HTTP API serves /api/health and /api/usage', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, resolve));

  try {
    const { port } = server.address();
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const usageRes = await fetch(`http://127.0.0.1:${port}/api/usage?service=search`);
    assert.equal(usageRes.status, 200);
    const usage = await usageRes.json();
    assert.equal(usage.services.length, 1);
    assert.equal(usage.services[0].service, 'search');
    assert.equal(usage.services[0].status, 'degrading');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
