import fs from 'node:fs';
import path from 'node:path';
import { CSS, esc, listRuns, resultsRoot } from './lib.mjs';

const args = process.argv.slice(2);
let runs = args.length ? args : null;
if (!runs) {
  const latest = new Map();
  for (const r of listRuns()) {
    if (!fs.existsSync(path.join(resultsRoot, r, 'summary.json'))) continue;
    const key = r.slice(0, -20);
    latest.set(key, r);
  }
  runs = [...latest.values()];
}
if (!runs.length) throw new Error('no runs with summary.json found; run npm run report first');

const rows = [];
for (const r of runs) {
  const dir = path.isAbsolute(r) ? r : path.join(resultsRoot, r);
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
  if (!s.byMode) continue;
  for (const [mode, m] of Object.entries(s.byMode)) {
    const q = m.questions;
    rows.push({
      region: s.region,
      scenario: s.scenario,
      mode,
      run: s.runId,
      learners: `${m.ok}/${m.learners}`,
      answered: `${q.answered}/${q.asked}`,
      errorRatePct: q.errorRatePct,
      timeouts: q.timeouts,
      fwrtMedian: q.fwrt.median,
      fwrtP95: q.fwrt.p95,
      fsrtMedian: q.fsrt.median,
      fsrtP90: q.fsrt.p90,
      fsrtP95: q.fsrt.p95,
      fsrtP99: q.fsrt.p99,
      overallMedian: q.overall.median,
      overallP95: q.overall.p95,
    });
  }
}
if (!rows.length) throw new Error('no v2 runs found; run npm run report first');
rows.sort((a, b) => a.mode.localeCompare(b.mode) || a.scenario.localeCompare(b.scenario) || a.region.localeCompare(b.region));

const cols = Object.keys(rows[0]);
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>AIMA perf – comparison</title><style>${CSS}</style></head><body>
<h1>AIMA AI response-time comparison</h1>
<p>All times in ms from question submit. FSRT = first complete sentence (key metric).</p>
<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</table>
</body></html>`;
const out = path.join(resultsRoot, 'comparison.html');
fs.writeFileSync(out, html);
console.table(rows.map(({ run, ...r }) => r));
console.log(`Comparison: ${out}`);
