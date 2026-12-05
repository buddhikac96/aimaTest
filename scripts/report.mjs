import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resultsRoot = path.join(root, 'results');

function pickRunDir() {
  const arg = process.argv[2];
  if (arg) return path.isAbsolute(arg) ? arg : path.join(resultsRoot, arg);
  const dirs = fs
    .readdirSync(resultsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  if (!dirs.length) throw new Error(`no runs in ${resultsRoot}`);
  return path.join(resultsRoot, dirs[dirs.length - 1]);
}

const runDir = pickRunDir();
const students = fs
  .readdirSync(runDir)
  .filter((f) => /^student-\d+\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(runDir, f), 'utf8')));

if (!students.length) throw new Error(`no student results in ${runDir}`);

function pct(values, p) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1);
  return v[Math.max(0, i)];
}

function stat(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return {
    n: v.length,
    min: v.length ? Math.min(...v) : null,
    p50: pct(v, 50),
    p90: pct(v, 90),
    p95: pct(v, 95),
    max: v.length ? Math.max(...v) : null,
    avg: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null,
  };
}

function apiMs(s, name) {
  const c = s.api.filter((a) => a.name === name && a.ms != null);
  return c.length ? c[c.length - 1].ms : null;
}

function media(s) {
  const withStats = s.samples.filter((x) => x.stats);
  if (withStats.length < 1) return {};
  const first = withStats[0].stats;
  const last = withStats[withStats.length - 1].stats;
  const secs = (withStats[withStats.length - 1].t - withStats[0].t) / 1000;
  const v = last.video;
  const a = last.audio;
  const lossPct = (lost, recv) => (lost + recv > 0 ? +((100 * lost) / (lost + recv)).toFixed(2) : null);
  return {
    avgFps: secs > 0 ? +((v.framesDecoded - first.video.framesDecoded) / secs).toFixed(1) : null,
    freezeCount: v.freezeCount,
    freezeSeconds: +v.totalFreezesDuration.toFixed(1),
    videoLossPct: lossPct(v.packetsLost, v.packetsReceived),
    audioLossPct: lossPct(a.packetsLost, a.packetsReceived),
    maxVideoJitterMs: Math.round(Math.max(...withStats.map((x) => x.stats.video.jitter)) * 1000),
    maxAudioJitterMs: Math.round(Math.max(...withStats.map((x) => x.stats.audio.jitter)) * 1000),
    maxRttMs: Math.max(...withStats.map((x) => x.stats.rttMs ?? 0)) || null,
    concealedPct:
      a.totalSamplesReceived > 0 ? +((100 * a.concealedSamples) / a.totalSamplesReceived).toFixed(2) : null,
    avgVideoKbps: secs > 0 ? Math.round(((v.bytesReceived - first.video.bytesReceived) * 8) / secs / 1000) : null,
  };
}

const rows = students.map((s) => {
  const m = media(s);
  const qs = s.questions;
  const disconnects = s.wsEvents.filter((e) => e.type === 'close').length;
  return {
    student: s.index + 1,
    email: s.email,
    status: s.status,
    failedStep: s.failedStep ?? '',
    error: s.error ?? '',
    loginMs: s.timings.loginMs,
    joinMs: apiMs(s, 'join'),
    classroomMs: apiMs(s, 'classroom'),
    tokenMs: apiMs(s, 'token'),
    clickToWsOpenMs: s.timings.clickToWsOpenMs,
    clickToAvatarMs: s.timings.clickToAvatarMs,
    clickToFirstSlideMs: s.timings.clickToFirstSlideMs,
    inRoomSeconds: s.timings.inRoomSeconds,
    questions: qs.length,
    answered: qs.filter((q) => q.finalMs != null).length,
    echoMs: qs.map((q) => q.echoMs).filter((x) => x != null).join(' '),
    firstTokenMs: qs.map((q) => q.firstTokenMs).filter((x) => x != null).join(' '),
    answerMs: qs.map((q) => q.finalMs).filter((x) => x != null).join(' '),
    wsOpens: s.wsEvents.filter((e) => e.type === 'open').length,
    wsCloses: disconnects,
    maxWatching: Math.max(0, ...s.samples.map((x) => x.watching ?? 0)),
    lastSlide: [...s.samples].reverse().find((x) => x.slide != null)?.slide ?? null,
    apiFailures: s.api.filter((a) => (a.failed && !a.failed.includes('ERR_ABORTED')) || (a.status ?? 0) >= 400).length,
    consoleErrors: s.consoleErrors.length,
    ...m,
  };
});

const allQ = students.flatMap((s) => s.questions);
const bucketMs = 10_000;
const buckets = new Map();
for (const s of students) {
  for (const x of s.samples) {
    if (x.slide == null) continue;
    const b = Math.floor(x.t / bucketMs);
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push(x.slide);
  }
}
const drifts = [...buckets.values()].filter((v) => v.length > 1).map((v) => Math.max(...v) - Math.min(...v));

const summary = {
  runDir,
  students: students.length,
  ok: students.filter((s) => s.status === 'ok').length,
  failed: students.filter((s) => s.status === 'failed').length,
  failuresByStep: students
    .filter((s) => s.status === 'failed')
    .reduce((acc, s) => ((acc[s.failedStep] = (acc[s.failedStep] ?? 0) + 1), acc), {}),
  maxWatchingSeen: Math.max(0, ...rows.map((r) => r.maxWatching)),
  avatarMissing: rows.filter((r) => r.clickToFirstSlideMs != null && r.clickToAvatarMs == null).length,
  timingsMs: {
    login: stat(rows.map((r) => r.loginMs)),
    apiJoin: stat(rows.map((r) => r.joinMs)),
    apiClassroom: stat(rows.map((r) => r.classroomMs)),
    apiToken: stat(rows.map((r) => r.tokenMs)),
    clickToWsOpen: stat(rows.map((r) => r.clickToWsOpenMs)),
    clickToAvatar: stat(rows.map((r) => r.clickToAvatarMs)),
    clickToFirstSlide: stat(rows.map((r) => r.clickToFirstSlideMs)),
  },
  qa: {
    asked: allQ.length,
    echoed: allQ.filter((q) => q.echoMs != null).length,
    answered: allQ.filter((q) => q.finalMs != null).length,
    echoMs: stat(allQ.map((q) => q.echoMs)),
    firstTokenMs: stat(allQ.map((q) => q.firstTokenMs)),
    fullAnswerMs: stat(allQ.map((q) => q.finalMs)),
  },
  media: {
    avgFps: stat(rows.map((r) => r.avgFps)),
    freezeCount: stat(rows.map((r) => r.freezeCount)),
    freezeSeconds: stat(rows.map((r) => r.freezeSeconds)),
    videoLossPct: stat(rows.map((r) => r.videoLossPct)),
    audioLossPct: stat(rows.map((r) => r.audioLossPct)),
    maxRttMs: stat(rows.map((r) => r.maxRttMs)),
  },
  slideDrift: { samples: drifts.length, max: drifts.length ? Math.max(...drifts) : null, p95: pct(drifts, 95) },
  wsReconnects: rows.reduce((a, r) => a + Math.max(0, r.wsOpens - 1), 0),
  apiFailures: rows.reduce((a, r) => a + r.apiFailures, 0),
};

const cols = Object.keys(rows.reduce((acc, r) => Object.assign(acc, r), {}));
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
fs.writeFileSync(
  path.join(runDir, 'summary.csv'),
  [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n'),
);
fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2));

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const statTable = (title, obj) => `
<h2>${esc(title)}</h2>
<table><tr><th>metric</th><th>n</th><th>min</th><th>p50</th><th>p90</th><th>p95</th><th>max</th><th>avg</th></tr>
${Object.entries(obj)
  .map(
    ([k, v]) =>
      `<tr><td>${esc(k)}</td><td>${v.n}</td><td>${v.min ?? ''}</td><td>${v.p50 ?? ''}</td><td>${v.p90 ?? ''}</td><td>${v.p95 ?? ''}</td><td>${v.max ?? ''}</td><td>${v.avg ?? ''}</td></tr>`,
  )
  .join('')}
</table>`;

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>AIMA AI session load test – ${esc(path.basename(runDir))}</title>
<style>
body{font-family:system-ui,Segoe UI,sans-serif;margin:24px;color:#1b1f24}
table{border-collapse:collapse;margin:8px 0 24px;font-size:13px}
th,td{border:1px solid #d0d7de;padding:4px 8px;text-align:right}
th{background:#f6f8fa}td:first-child,th:first-child{text-align:left}
.kpi{display:inline-block;margin:0 24px 16px 0}.kpi b{font-size:22px;display:block}
.failed{background:#ffebe9}
</style></head><body>
<h1>AIMA AI teaching session – load test</h1>
<p>Run: <code>${esc(path.basename(runDir))}</code></p>
<div class="kpi"><b>${summary.students}</b>students</div>
<div class="kpi"><b>${summary.ok}</b>completed</div>
<div class="kpi"><b>${summary.failed}</b>failed</div>
<div class="kpi"><b>${summary.maxWatchingSeen}</b>max "students watching"</div>
<div class="kpi"><b>${summary.avatarMissing}</b>avatar never shown</div>
<div class="kpi"><b>${summary.qa.answered}/${summary.qa.asked}</b>questions answered</div>
<div class="kpi"><b>${summary.slideDrift.max ?? '-'}</b>max slide drift</div>
<div class="kpi"><b>${summary.wsReconnects}</b>WS reconnects</div>
<div class="kpi"><b>${summary.apiFailures}</b>API failures</div>
${Object.keys(summary.failuresByStep).length ? `<p>Failures by step: ${esc(JSON.stringify(summary.failuresByStep))}</p>` : ''}
${statTable('Join timings (ms)', summary.timingsMs)}
${statTable('Q&A latency (ms, from Enter)', { echo: summary.qa.echoMs, firstToken: summary.qa.firstTokenMs, fullAnswer: summary.qa.fullAnswerMs })}
${statTable('Media quality (per student)', summary.media)}
<h2>Per student</h2>
<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
${rows.map((r) => `<tr class="${r.status === 'failed' ? 'failed' : ''}">${cols.map((c) => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('\n')}
</table>
</body></html>`;
fs.writeFileSync(path.join(runDir, 'report.html'), html);

console.log(JSON.stringify({ ...summary, runDir: undefined }, null, 2));
console.log(`\nReport: ${path.join(runDir, 'report.html')}`);
