const state = {
  service: 'all',
  from: '',
  to: '',
  q: '',
  metric: 'errorRatePct',
  dateBounds: { min: '', max: '' },
  lastData: null,
};

const els = {
  alertsPanel: document.getElementById('alerts-panel'),
  dateWindowLabel: document.getElementById('date-window-label'),
  serviceFilter: document.getElementById('service-filter'),
  fromDate: document.getElementById('from-date'),
  toDate: document.getElementById('to-date'),
  searchInput: document.getElementById('search-input'),
  resetBtn: document.getElementById('reset-btn'),
  kpiRequests: document.getElementById('kpi-requests'),
  kpiErrors: document.getElementById('kpi-errors'),
  kpiErrorRate: document.getElementById('kpi-error-rate'),
  kpiLatency: document.getElementById('kpi-latency'),
  kpiLatencyNote: document.getElementById('kpi-latency-note'),
  kpiCost: document.getElementById('kpi-cost'),
  kpiCostNote: document.getElementById('kpi-cost-note'),
  chart: document.getElementById('trend-chart'),
  chartSubtitle: document.getElementById('chart-subtitle'),
  chartTooltip: document.getElementById('chart-tooltip'),
  servicesTbody: document.getElementById('services-tbody'),
  recordsTbody: document.getElementById('records-tbody'),
  recordsCount: document.getElementById('records-count'),
  qualitySummary: document.getElementById('quality-summary'),
  qualityList: document.getElementById('quality-list'),
};

const fmtInt = new Intl.NumberFormat('en-US');
const fmtUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function fetchUsage() {
  const params = new URLSearchParams();
  if (state.service && state.service !== 'all') params.set('service', state.service);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  if (state.q) params.set('q', state.q);

  const res = await fetch(`/api/usage?${params.toString()}`);
  if (!res.ok) throw new Error('Failed to load usage data');
  const data = await res.json();
  state.lastData = data;
  renderAll(data);
}

function populateControls(data) {
  if (els.serviceFilter.options.length <= 1) {
    for (const svc of data.allServices) {
      const opt = document.createElement('option');
      opt.value = svc;
      opt.textContent = svc;
      els.serviceFilter.appendChild(opt);
    }
  }
  els.serviceFilter.value = state.service;

  if (!state.dateBounds.min && data.dateBounds.min) {
    state.dateBounds = data.dateBounds;
    els.fromDate.min = data.dateBounds.min;
    els.fromDate.max = data.dateBounds.max;
    els.toDate.min = data.dateBounds.min;
    els.toDate.max = data.dateBounds.max;
  }

  const activeFrom = state.from || data.dateBounds.min;
  const activeTo = state.to || data.dateBounds.max;
  els.dateWindowLabel.textContent = `${activeFrom} to ${activeTo} · ${data.summary.recordCount} records`;
}

function renderAlerts(services) {
  const flagged = services.filter((s) => s.status === 'degrading');
  if (flagged.length === 0) {
    els.alertsPanel.classList.add('hidden');
    els.alertsPanel.innerHTML = '';
    return;
  }

  els.alertsPanel.classList.remove('hidden');
  els.alertsPanel.innerHTML = flagged
    .map(
      (s) => `
      <div class="alert-row">
        <div>
          <strong>Needs Attention: ${escapeHtml(s.service)}</strong>
          <div class="alert-detail">${escapeHtml(s.reasons.join(' · '))}</div>
        </div>
        <button type="button" class="btn-primary" data-inspect="${escapeHtml(s.service)}">
          Inspect ${escapeHtml(s.service)}
        </button>
      </div>
    `
    )
    .join('');

  els.alertsPanel.querySelectorAll('[data-inspect]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.service = btn.dataset.inspect;
      fetchUsage();
    });
  });
}

function renderKpis(summary) {
  els.kpiRequests.textContent = fmtInt.format(summary.totalRequests);
  els.kpiErrors.textContent = `${fmtInt.format(summary.totalErrors)} total errors`;

  els.kpiErrorRate.textContent = `${summary.errorRatePct.toFixed(2)}%`;
  els.kpiErrorRate.classList.toggle('warn', summary.errorRatePct >= 1.5);

  els.kpiLatency.textContent = summary.avgP95Ms !== null ? `${summary.avgP95Ms} ms` : '—';
  const missingLat = summary.recordCount - summary.latencyRecordCount;
  els.kpiLatencyNote.textContent =
    missingLat > 0
      ? `${summary.latencyRecordCount} valid readings (${missingLat} null excluded)`
      : `Across ${summary.latencyRecordCount} readings`;

  els.kpiCost.textContent = fmtUsd.format(summary.totalCostUsd);
  const excludedCost = summary.recordCount - summary.costRecordCount;
  els.kpiCostNote.textContent =
    excludedCost > 0
      ? `${excludedCost} invalid negative cost entry excluded`
      : `Across ${summary.costRecordCount} billed rows`;
}

function renderChart(daily) {
  const svg = els.chart;
  svg.innerHTML = '';
  els.chartTooltip.classList.add('hidden');

  if (!daily.length) {
    svg.innerHTML = '<text x="400" y="110" text-anchor="middle" fill="#6b7280" font-size="14">No data for current filters</text>';
    return;
  }

  const metric = state.metric;
  const labels = {
    errorRatePct: 'Error Rate (%)',
    avgP95Ms: 'Avg p95 Latency (ms)',
    totalRequests: 'Total Requests',
    totalCostUsd: 'Total Cost (USD)',
  };
  els.chartSubtitle.textContent = `${labels[metric]} · ${state.service === 'all' ? 'All services' : state.service}`;

  const W = 800;
  const H = 220;
  const pad = { top: 18, right: 20, bottom: 28, left: 56 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const values = daily.map((d) => d[metric]).filter((v) => v !== null && Number.isFinite(v));
  const rawMax = values.length ? Math.max(...values) : 0;
  const maxVal = rawMax > 0 ? rawMax * 1.1 : 1;

  // Horizontal grid lines
  for (let i = 0; i <= 3; i += 1) {
    const y = pad.top + (plotH * i) / 3;
    const val = maxVal * (1 - i / 3);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', W - pad.right);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#e5e7eb');
    line.setAttribute('stroke-dasharray', '3 3');
    svg.appendChild(line);

    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', pad.left - 8);
    text.setAttribute('y', y + 4);
    text.setAttribute('text-anchor', 'end');
    text.setAttribute('fill', '#6b7280');
    text.setAttribute('font-size', '11');
    text.textContent = metric === 'errorRatePct' ? `${val.toFixed(1)}%` : fmtInt.format(Math.round(val));
    svg.appendChild(text);
  }

  const points = daily.map((d, idx) => {
    const x =
      daily.length === 1
        ? pad.left + plotW / 2
        : pad.left + (idx / (daily.length - 1)) * plotW;
    const v = d[metric];
    const y = v === null ? null : pad.top + plotH - (v / maxVal) * plotH;
    return { x, y, d, v };
  });

  const validPoints = points.filter((p) => p.y !== null);
  if (validPoints.length > 1) {
    const pathData = validPoints
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', metric === 'errorRatePct' ? '#dc2626' : '#2563eb');
    path.setAttribute('stroke-width', '2.5');
    svg.appendChild(path);
  }

  // X-axis first/last date labels
  const firstLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  firstLabel.setAttribute('x', pad.left);
  firstLabel.setAttribute('y', H - 6);
  firstLabel.setAttribute('fill', '#6b7280');
  firstLabel.setAttribute('font-size', '11');
  firstLabel.textContent = daily[0].date;
  svg.appendChild(firstLabel);

  if (daily.length > 1) {
    const lastLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    lastLabel.setAttribute('x', W - pad.right);
    lastLabel.setAttribute('y', H - 6);
    lastLabel.setAttribute('text-anchor', 'end');
    lastLabel.setAttribute('fill', '#6b7280');
    lastLabel.setAttribute('font-size', '11');
    lastLabel.textContent = daily[daily.length - 1].date;
    svg.appendChild(lastLabel);
  }

  // Interactive dots
  for (const p of validPoints) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', p.x);
    circle.setAttribute('cy', p.y);
    circle.setAttribute('r', '4');
    circle.setAttribute('fill', metric === 'errorRatePct' ? '#dc2626' : '#2563eb');
    circle.style.cursor = 'pointer';

    circle.addEventListener('mouseenter', () => {
      const formatted =
        metric === 'errorRatePct'
          ? `${p.v.toFixed(2)}%`
          : metric === 'totalCostUsd'
          ? fmtUsd.format(p.v)
          : metric === 'avgP95Ms'
          ? `${p.v} ms`
          : fmtInt.format(p.v);
      els.chartTooltip.textContent = `${p.d.date}: ${formatted}`;
      els.chartTooltip.style.left = `${(p.x / W) * 100}%`;
      els.chartTooltip.style.top = `${(p.y / H) * 100}%`;
      els.chartTooltip.classList.remove('hidden');
    });
    circle.addEventListener('mouseleave', () => {
      els.chartTooltip.classList.add('hidden');
    });
    svg.appendChild(circle);
  }
}

function renderServicesTable(services) {
  if (!services.length) {
    els.servicesTbody.innerHTML = '<tr><td colspan="8" class="muted">No services match current filters.</td></tr>';
    return;
  }

  els.servicesTbody.innerHTML = services
    .map(
      (s) => `
      <tr class="clickable" data-service="${escapeHtml(s.service)}">
        <td><span class="badge badge-${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
        <td><strong>${escapeHtml(s.service)}</strong></td>
        <td>${escapeHtml(s.region)}</td>
        <td class="num">${fmtInt.format(s.totalRequests)}</td>
        <td class="num">${s.errorRatePct.toFixed(2)}%</td>
        <td class="num">${s.avgP95Ms !== null ? `${s.avgP95Ms} ms` : '—'}</td>
        <td class="num">${fmtUsd.format(s.totalCostUsd)}</td>
        <td class="muted">${s.reasons.length ? escapeHtml(s.reasons.join('; ')) : 'Stable'}</td>
      </tr>
    `
    )
    .join('');

  els.servicesTbody.querySelectorAll('tr[data-service]').forEach((row) => {
    row.addEventListener('click', () => {
      state.service = state.service === row.dataset.service ? 'all' : row.dataset.service;
      fetchUsage();
    });
  });
}

function renderQuality(quality) {
  const counts = [
    `${quality.normalizedCaseCount} case-normalized`,
    `${quality.exactDuplicatesRemoved} exact duplicate removed`,
    `${quality.conflictingDuplicatesMerged} conflicting duplicate merged`,
    `${quality.nullLatencyCount} null p95_ms excluded from avg`,
    `${quality.negativeCostCount} negative cost excluded`,
  ];
  if (quality.reorderedRows) counts.push('chronologically sorted');
  els.qualitySummary.textContent = `Data quality checks applied (${counts.join(' · ')})`;
  els.qualityList.innerHTML = quality.issues.map((issue) => `<li>${escapeHtml(issue)}</li>`).join('');
}

function renderRecordsTable(records) {
  els.recordsCount.textContent = `${records.length} daily rows (newest first)`;
  const ordered = [...records].reverse();
  els.recordsTbody.innerHTML = ordered
    .map((r) => {
      const errRate = r.requests > 0 ? ((r.errors / r.requests) * 100).toFixed(2) : '0.00';
      return `
        <tr>
          <td>${escapeHtml(r.date)}</td>
          <td>${escapeHtml(r.service)}</td>
          <td>${escapeHtml(r.region)}</td>
          <td class="num">${fmtInt.format(r.requests)}</td>
          <td class="num">${fmtInt.format(r.errors)}</td>
          <td class="num">${errRate}%</td>
          <td class="num">${r.p95_ms !== null ? r.p95_ms : '—'}</td>
          <td class="num">${r.cost_usd !== null ? fmtUsd.format(r.cost_usd) : '— (invalid)'}</td>
        </tr>
      `;
    })
    .join('');
}

function renderAll(data) {
  populateControls(data);
  renderAlerts(data.services);
  renderKpis(data.summary);
  renderChart(data.daily);
  renderServicesTable(data.services);
  renderQuality(data.quality);
  renderRecordsTable(data.records);
}

// Event wiring
els.serviceFilter.addEventListener('change', (e) => {
  state.service = e.target.value;
  fetchUsage();
});

els.fromDate.addEventListener('change', (e) => {
  state.from = e.target.value;
  fetchUsage();
});

els.toDate.addEventListener('change', (e) => {
  state.to = e.target.value;
  fetchUsage();
});

let searchTimer;
els.searchInput.addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value;
    fetchUsage();
  }, 150);
});

document.querySelectorAll('[data-range]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const range = btn.dataset.range;
    if (range === 'all' || !state.dateBounds.max) {
      state.from = '';
      state.to = '';
    } else {
      const days = Number(range);
      const maxDate = new Date(`${state.dateBounds.max}T00:00:00Z`);
      maxDate.setUTCDate(maxDate.getUTCDate() - (days - 1));
      state.from = maxDate.toISOString().slice(0, 10);
      state.to = state.dateBounds.max;
    }
    els.fromDate.value = state.from;
    els.toDate.value = state.to;
    fetchUsage();
  });
});

els.resetBtn.addEventListener('click', () => {
  state.service = 'all';
  state.from = '';
  state.to = '';
  state.q = '';
  els.serviceFilter.value = 'all';
  els.fromDate.value = '';
  els.toDate.value = '';
  els.searchInput.value = '';
  fetchUsage();
});

document.querySelectorAll('.tab[data-metric]').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab[data-metric]').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    state.metric = tab.dataset.metric;
    if (state.lastData) renderChart(state.lastData.daily);
  });
});

fetchUsage().catch((err) => {
  els.dateWindowLabel.textContent = `Error: ${err.message}`;
});
