import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const resultsRoot = path.join(root, 'results');

export function listRuns() {
  if (!fs.existsSync(resultsRoot)) return [];
  return fs
    .readdirSync(resultsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.slice(-19).localeCompare(b.slice(-19)));
}

export function resolveRun(arg) {
  if (arg) return path.isAbsolute(arg) ? arg : path.join(resultsRoot, arg);
  const runs = listRuns();
  if (!runs.length) throw new Error(`no runs in ${resultsRoot}`);
  return path.join(resultsRoot, runs[runs.length - 1]);
}

export function loadLearners(runDir) {
  return fs
    .readdirSync(runDir)
    .filter((f) => /^learner-\d+-\w+\.json$/.test(f))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(runDir, f), 'utf8')));
}

const nums = (values) => values.filter((x) => typeof x === 'number' && Number.isFinite(x));

export function pct(values, p) {
  const v = nums(values).sort((a, b) => a - b);
  if (!v.length) return null;
  const rank = (p / 100) * (v.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return Math.round(v[lo] + (v[hi] - v[lo]) * (rank - lo));
}

export function stat(values) {
  const v = nums(values);
  return {
    n: v.length,
    min: v.length ? Math.min(...v) : null,
    avg: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null,
    median: pct(v, 50),
    p90: pct(v, 90),
    p95: pct(v, 95),
    p99: pct(v, 99),
    max: v.length ? Math.max(...v) : null,
  };
}

export function questionStats(qs) {
  const asked = qs.length;
  const answered = qs.filter((q) => q.status === 'answered').length;
  const timeouts = qs.filter((q) => q.status === 'timeout').length;
  const errors = qs.filter((q) => q.status === 'error').length;
  return {
    asked,
    answered,
    timeouts,
    errors,
    errorRatePct: asked ? +((100 * (timeouts + errors)) / asked).toFixed(1) : null,
    overall: stat(qs.map((q) => q.overallMs)),
    fwrt: stat(qs.map((q) => q.fwrtMs)),
    fsrt: stat(qs.map((q) => q.fsrtMs)),
    spokenFwrt: stat(qs.map((q) => q.spokenFwrtMs)),
    spokenFsrt: stat(qs.map((q) => q.spokenFsrtMs)),
    spokenOverall: stat(qs.map((q) => q.spokenOverallMs)),
    appSpeaking: stat(qs.map((q) => q.appSpeakingMs)),
  };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const STAT_COLS = ['n', 'min', 'avg', 'median', 'p90', 'p95', 'p99', 'max'];

export function statRows(obj, labels = {}) {
  return Object.entries(obj)
    .filter(([, v]) => v && typeof v === 'object' && 'n' in v)
    .map(([k, v]) => `<tr><td>${esc(labels[k] ?? k)}</td>${STAT_COLS.map((c) => `<td>${v[c] ?? ''}</td>`).join('')}</tr>`)
    .join('');
}

export function statTable(title, obj, labels) {
  return `<h3>${esc(title)}</h3><table><tr><th>metric (ms)</th>${STAT_COLS.map((c) => `<th>${c}</th>`).join('')}</tr>${statRows(obj, labels)}</table>`;
}

export function csv(rows) {
  const cols = Object.keys(rows.reduce((acc, r) => Object.assign(acc, r), {}));
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

export const CSS = `
body{font-family:system-ui,Segoe UI,sans-serif;margin:24px;color:#1b1f24;max-width:1400px}
table{border-collapse:collapse;margin:6px 0 20px;font-size:13px}
th,td{border:1px solid #d0d7de;padding:4px 8px;text-align:right}
th{background:#f6f8fa}td:first-child,th:first-child{text-align:left}
.kpi{display:inline-block;margin:0 24px 16px 0;vertical-align:top}.kpi b{font-size:22px;display:block}
.failed{background:#ffebe9}.note{background:#fff8c5;padding:8px 12px;border-radius:6px;margin:8px 0}
h2{margin-top:32px;border-bottom:1px solid #d0d7de;padding-bottom:4px}
.scroll{overflow-x:auto}
`;

export const METRIC_LABELS = {
  overall: 'Overall response (text answer complete)',
  fwrt: 'FWRT – first word (text)',
  fsrt: 'FSRT – first sentence (text) ★',
  spokenFwrt: 'FWRT – first word heard (audio/captions)',
  spokenFsrt: 'FSRT – first sentence heard (captions)',
  spokenOverall: 'Overall – answer finished speaking (captions)',
  appSpeaking: 'App mark: "avatar speaking" (Mentor)',
};
