import { STALTA_THRESHOLD } from './charts.js';

// An eruption is considered possible 7 to 14 days after a signal.
export const STALTA_LEAD_DAYS = 7;
export const STALTA_WATCH_DAYS = 14;
// How far back the warning lists earlier signals.
export const STALTA_LOG_DAYS = 30;
const DAY_MS = 86400000;

const addDays = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().substring(0, 10);
const isoDay = r => (r.DATE || '').toString().substring(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(isoDay(b)) - Date.parse(isoDay(a))) / DAY_MS);

// Runs of signals, oldest first. Only a reading below the threshold ends a run;
// blank readings and missing days do not.
function signalRuns(records) {
  const runs = [];
  let run = null;
  for (const r of records) {
    const ratio = parseFloat(r.STALTA);
    if (isNaN(ratio)) continue;
    if (ratio < STALTA_THRESHOLD) {
      run = null;
    } else if (run) {
      run.last = r;
      run.peak = Math.max(run.peak, ratio);
    } else {
      run = { first: r, last: r, peak: ratio };
      runs.push(run);
    }
  }
  return runs;
}

// State of the STA/LTA warning as of the volcano's latest record, or null when there is none.
//   active: the latest record is at or above the threshold
//   watch:  the last signal was at most STALTA_WATCH_DAYS ago
// first/last bound the latest run of signals.
// possibleFrom counts from the first signal and watchUntil from the last, so together they
// cover the 7-14 day window of every signal in the run.
// eruptions lists the days with a recorded eruption since the first signal.
// earlier lists the previous runs that ended in the last STALTA_LOG_DAYS, newest first.
export function getStaltaSignal(records) {
  if (!records || records.length === 0) return null;
  const runs = signalRuns(records);
  if (runs.length === 0) return null;
  const { first, last } = runs.pop();

  const latest = records[records.length - 1];
  const daysSince = daysBetween(last, latest);
  if (!(daysSince <= STALTA_WATCH_DAYS)) return null;
  return {
    status: last === latest ? 'active' : 'watch',
    first: isoDay(first),
    last: isoDay(last),
    daysSince,
    possibleFrom: addDays(isoDay(first), STALTA_LEAD_DAYS),
    watchUntil: addDays(isoDay(last), STALTA_WATCH_DAYS),
    eruptions: records.slice(records.indexOf(first)).filter(r => Number(r.eruption) === 1).map(isoDay),
    earlier: runs
      .filter(run => daysBetween(run.last, latest) <= STALTA_LOG_DAYS)
      .map(run => ({ first: isoDay(run.first), last: isoDay(run.last), peak: run.peak }))
      .reverse(),
  };
}
