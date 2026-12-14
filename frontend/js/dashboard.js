import { state } from './state.js';
import { VOLCANO_META } from './config.js';
import { STALTA_THRESHOLD, isRecorded } from './charts.js';
import { getStaltaSignal, STALTA_LOG_DAYS } from './stalta-signal.js';
import { updateTrendChart, updateRadarChart, updateNavigationButtons } from './charts.js';
import { updateMapMarkers } from './map.js';
import { updateLiveFeeds } from './kanlaon-snapshot.js';
import { updateAshDeposit } from './ash-deposit.js';
import { updateHazardZones } from './hazard-zones.js';

export function render() {
  document.getElementById('selected-volcano').textContent = `${state.currentVolcano} Volcano`;
  renderStaltaDetails();
  renderTabs();
  renderParams();
  updateMapMarkers();
  updateRadarChart();
  updateTrendChart();
  updateNavigationButtons();
}

const daysAgo = n => `${n} day${n === 1 ? '' : 's'} ago`;

// Card tag: the ratio is at the threshold now, or it was within the last 14 days.
function staltaTagHtml(signal) {
  if (!signal) return '';
  const text = signal.status === 'active'
    ? `STA/LTA ≥ ${STALTA_THRESHOLD.toFixed(1)}`
    : `Recent STA/LTA signal · <span>${daysAgo(signal.daysSince)}</span>`;
  return `<div class="stalta-tag">⚠ ${text}</div>`;
}

// Warning details for the selected volcano; hidden when it has no STA/LTA warning.
function renderStaltaDetails() {
  const el = document.getElementById('stalta-details');
  const signal = getStaltaSignal(state.dashboardData[state.currentVolcano]);
  el.hidden = !signal;
  if (!signal) {
    el.innerHTML = '';
    return;
  }
  const ago = signal.daysSince === 0 ? '' : ` (${daysAgo(signal.daysSince)})`;
  const first = signal.first === signal.last ? '' : `<span>First signal: ${signal.first}</span> | `;
  const runs = signal.earlier.map(run => {
    const days = run.first === run.last ? run.first : `${run.first} to ${run.last}`;
    return `<span>${days} (peak ${run.peak.toFixed(2)})</span>`;
  });
  const earlier = runs.length === 0 ? ''
    : `<div class="stalta-log">Earlier signals, past ${STALTA_LOG_DAYS} days: ${runs.join(' | ')}</div>`;
  const count = signal.eruptions.length;
  const eruption = count === 0 ? ''
    : `<div class="stalta-eruption">${count === 1 ? 'Eruption' : 'Eruptions'} recorded: ${signal.eruptions.join(', ')}</div>`;
  el.innerHTML = `
    <div class="stalta-detail ${signal.status === 'watch' ? 'stalta-watch' : ''}">
      <strong>Possible eruption from ${signal.possibleFrom} to ${signal.watchUntil}</strong>
      ${eruption}
      <div class="stalta-signal">${first}<span>Last signal: ${signal.last}${ago}</span> | <span>Warning until: ${signal.watchUntil}</span></div>
      ${earlier}
    </div>`;
}

function renderTabs() {
  const html = Object.keys(VOLCANO_META).map(vol => {
    const data = state.dashboardData[vol] || [];
    let level = 1;
    let date = 'N/A';
    if (data.length > 0) {
      const latest = data[data.length - 1];
      if (latest.AlertLevel) level = Math.round(parseFloat(latest.AlertLevel)) || 1;
      date = (latest.DATE || 'N/A').toString().substring(0, 10);
    }
    const signal = getStaltaSignal(data);
    const levelClass = level === 1 ? 'level-1' : level === 2 ? 'level-2' : 'level-3';
    const isActive = vol === state.currentVolcano ? 'active' : '';
    const staltaClass = !signal ? '' : signal.status === 'active' ? 'stalta-alert' : 'stalta-alert stalta-watch';
    return `
      <div class="vtab ${isActive} ${staltaClass}" onclick="selectVol('${vol}')" style="display:flex;justify-content:space-between;align-items:flex-start;gap:1rem">
        <div style="flex:1">
          <h3 style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.5rem">
            <span style="font-size:20px">🌋</span>
            ${vol} Volcano
          </h3>
          <p>${VOLCANO_META[vol].elevation} • ${VOLCANO_META[vol].type}</p>
          <p style="color:var(--text3);margin-top:0.3rem">As of: ${date}</p>
          ${staltaTagHtml(signal)}
        </div>
        <div class="alert-badge ${levelClass}">${level}</div>
      </div>`;
  }).join('');
  document.getElementById('volcano-tabs').innerHTML = html;
}

function renderParams() {
  const data = state.dashboardData[state.currentVolcano] || [];
  const container = document.getElementById('param-list');

  if (data.length === 0) {
    container.innerHTML = '<div class="loading">No data</div>';
    return;
  }

  const latest = data[data.length - 1];

  const params = [
    { key: 'VEQ', label: 'VEQ', unit: 'events/day' },
    { key: 'VolcanicTremors', label: 'Volcanic Tremors', unit: 'events/day' },
    { key: 'Rockfall', label: 'Rockfall', unit: 'events/day' },
    { key: 'PDCEvents', label: 'PDC Events', unit: 'events/day' },
    { key: 'SO2Flux', label: 'SO₂ Flux', unit: 'tons/day' },
    { key: 'PlumeHeight', label: 'Plume Height', unit: 'm' },
    { key: 'STALTA', label: 'STA/LTA', unit: 'ratio' },
  ];

  const blank = v => v === null || v === undefined || v === '' || v === 'None' || v === 'none';

  let html = '';
  let found = 0;

  // A parameter is listed when the volcano has ever reported it, so a zero
  // reading shows as 0 and a day without a report shows as —.
  for (const p of params) {
    if (!isRecorded(state.currentVolcano, p.key)) continue;
    const val = latest[p.key];
    let display = '—';
    if (!blank(val)) {
      const num = parseFloat(val);
      display = isNaN(num) ? val : Math.round(num * 100) / 100;
    }
    html += `
      <div class="param-item">
        <div>
          <div style="font-size:14px;color:var(--text2);text-transform:uppercase">${p.label}</div>
          <div style="font-size:12px;color:var(--text3);margin-top:0.2rem">${p.unit}</div>
        </div>
        <div class="param-value">${display}</div>
      </div>`;
    found++;
  }
  container.innerHTML = found === 0 ? '<div class="error">⚠️ No active parameters</div>' : html;
  capParamList(container);
}

// The panel keeps its four-parameter height; more parameters scroll.
const PARAMS_VISIBLE = 4;
function capParamList(container) {
  container.style.maxHeight = '';
  container.classList.remove('scrollable');
  const items = container.querySelectorAll('.param-item');
  if (items.length <= PARAMS_VISIBLE) return;
  const padBottom = parseFloat(getComputedStyle(container).paddingBottom);
  const height = items[PARAMS_VISIBLE].getBoundingClientRect().top - container.getBoundingClientRect().top + padBottom;
  if (height <= padBottom) return; // not laid out (panel hidden)
  container.style.maxHeight = `${height}px`;
  container.classList.add('scrollable');
}
window.addEventListener('resize', () => {
  const container = document.getElementById('param-list');
  if (container) capParamList(container);
});

export function selectVol(vol) {
  state.currentVolcano = vol;
  render();
  if (state.map) {
    const cfg = VOLCANO_META[vol];
    state.map.setView(cfg.coords, cfg.zoomLevel);
    updateHazardZones();
  }
  updateLiveFeeds();
  updateAshDeposit();
}
