import fs from 'node:fs';
import path from 'node:path';
import { CSS, METRIC_LABELS, csv, esc, loadLearners, questionStats, resolveRun, stat, statTable } from './lib.mjs';

const runDir = resolveRun(process.argv[2]);
const learners = loadLearners(runDir);
if (!learners.length) throw new Error(`no learner results in ${runDir}`);

const first = learners[0];
const apiMs = (l, name) => {
  const c = l.api.filter((a) => a.name === name && a.ms != null);
  return c.length ? c[c.length - 1].ms : null;
};

function media(l) {
  const s = l.samples.filter((x) => x.stats && x.stats.video);
  if (!s.length) return {};
  const a = s[0].stats;
  const b = s[s.length - 1].stats;
  const secs = (s[s.length - 1].t - s[0].t) / 1000;
  const loss = (lost, recv) => (lost + recv > 0 ? +((100 * lost) / (lost + recv)).toFixed(2) : null);
  return {
    avgFps: secs > 0 && b.video.tracks ? +((b.video.framesDecoded - a.video.framesDecoded) / secs).toFixed(1) : null,
    freezeCount: b.video.tracks ? b.video.freezeCount : null,
    freezeSeconds: b.video.tracks ? +b.video.totalFreezesDuration.toFixed(1) : null,
    videoLossPct: b.video.tracks ? loss(b.video.packetsLost, b.video.packetsReceived) : null,
    audioLossPct: b.audio.tracks ? loss(b.audio.packetsLost, b.audio.packetsReceived) : null,
    maxRttMs: Math.round(Math.max(0, ...s.map((x) => x.stats.rttMs ?? 0))) || null,
  };
}

const allQuestions = learners.flatMap((l) =>
  l.questions.map((q) => ({ learner: l.index + 1, email: l.email, mode: l.mode, course: l.course ?? '', ...q })),
);

const modes = [...new Set(learners.map((l) => l.mode))];
const byMode = Object.fromEntries(
  modes.map((m) => {
    const ls = learners.filter((l) => l.mode === m);
    const qs = allQuestions.filter((q) => q.mode === m);
    const lengths = [...new Set(qs.map((q) => q.length))].sort();
    const courses = [...new Set(ls.map((l) => l.course).filter(Boolean))].sort();
    return [
      m,
      {
        learners: ls.length,
        ok: ls.filter((l) => l.status === 'ok').length,
        failed: ls.filter((l) => l.status === 'failed').length,
        failuresByStep: ls
          .filter((l) => l.status === 'failed')
          .reduce((acc, l) => ((acc[`${l.failedStep}: ${l.error}`] = (acc[`${l.failedStep}: ${l.error}`] ?? 0) + 1), acc), {}),
        questions: questionStats(qs),
        byLength: Object.fromEntries(lengths.map((len) => [len, questionStats(qs.filter((q) => q.length === len))])),
        byCourse: Object.fromEntries(courses.map((c) => [c, questionStats(qs.filter((q) => q.course === c))])),
        join: {
          login: stat(ls.map((l) => l.timings.loginMs)),
          pageLoad: stat(ls.map((l) => l.timings.pageLoadMs)),
          ...(m === 'instructor'
            ? {
                apiJoin: stat(ls.map((l) => apiMs(l, 'join'))),
                apiToken: stat(ls.map((l) => apiMs(l, 'token'))),
                clickToWsOpen: stat(ls.map((l) => l.timings.clickToWsOpenMs)),
                clickToFirstSlide: stat(ls.map((l) => l.timings.clickToFirstSlideMs)),
                clickToAvatar: stat(ls.map((l) => l.timings.clickToAvatarMs)),
              }
            : {
                apiAnamToken: stat(ls.map((l) => apiMs(l, 'anam-token'))),
                apiMentorChat: stat(ls.flatMap((l) => l.api.filter((a) => a.name === 'mentor-chat').map((a) => a.ms))),
              }),
        },
        media: m === 'instructor' ? Object.fromEntries(['avgFps', 'freezeCount', 'freezeSeconds', 'videoLossPct', 'audioLossPct', 'maxRttMs'].map((k) => [k, stat(ls.map((l) => media(l)[k]))])) : null,
        maxWatching: Math.max(0, ...ls.flatMap((l) => l.samples.map((s) => s.watching ?? 0))),
        avatarMissing: ls.filter((l) => l.mode === 'instructor' && l.timings.clickToFirstSlideMs != null && l.timings.clickToAvatarMs == null).length,
        anamBlockedLearners: ls.filter((l) => l.anamBlocked > 0).length,
        apiFailures: ls.reduce((acc, l) => acc + l.api.filter((a) => (a.failed && !a.failed.includes('ERR_ABORTED') && a.name !== 'anam') || (a.status ?? 0) >= 400).length, 0),
        wsReconnects: ls.reduce((acc, l) => acc + Math.max(0, l.wsEvents.filter((e) => e.type === 'open').length - 1), 0),
      },
    ];
  }),
);

const modeTitle = { instructor: 'AI Instructor', mentor: 'AI Mentor' };
const notes = [...new Set(learners.flatMap((l) => l.notes ?? []))];
for (const m of modes) {
  const gaps = allQuestions.filter((q) => q.mode === m && q.fwrtMs != null && q.overallMs != null).map((q) => q.overallMs - q.fwrtMs);
  if (gaps.length && stat(gaps).median < 100) {
    notes.push(
      `${modeTitle[m] ?? m}: the answer reached the browser in one piece (median ${stat(gaps).median}ms between first word and last word), so FWRT ≈ FSRT ≈ Overall. Either the backend sends the whole answer at once or a proxy on this network buffers the stream; run from a network without a proxy to tell which.`,
    );
  }
}
const summary = {
  runId: path.basename(runDir),
  region: first.region,
  environment: first.environment,
  scenario: first.scenario,
  startedAt: new Date(Math.min(...learners.map((l) => l.startedAt))).toISOString(),
  learners: learners.length,
  ok: learners.filter((l) => l.status === 'ok').length,
  failed: learners.filter((l) => l.status === 'failed').length,
  notes,
  byMode,
};

const learnerRows = learners.map((l) => {
  const qs = l.questions;
  return {
    learner: l.index + 1,
    email: l.email,
    mode: l.mode,
    course: l.course ?? '',
    status: l.status,
    failedStep: l.failedStep ?? '',
    error: l.error ?? '',
    loginMs: l.timings.loginMs,
    pageLoadMs: l.timings.pageLoadMs,
    clickToFirstSlideMs: l.timings.clickToFirstSlideMs,
    clickToAvatarMs: l.timings.clickToAvatarMs,
    asked: qs.length,
    answered: qs.filter((q) => q.status === 'answered').length,
    timeouts: qs.filter((q) => q.status === 'timeout').length,
    errors: qs.filter((q) => q.status === 'error').length,
    medianFsrtMs: stat(qs.map((q) => q.fsrtMs)).median,
    medianOverallMs: stat(qs.map((q) => q.overallMs)).median,
    anamBlocked: l.anamBlocked,
    consoleErrors: l.consoleErrors.length,
    ...media(l),
  };
});

const questionRows = allQuestions.map((q) => ({
  learner: q.learner,
  mode: q.mode,
  course: q.course,
  questionId: q.id,
  length: q.length,
  status: q.status,
  sentAt: new Date(q.sentAt).toISOString(),
  fwrtMs: q.fwrtMs,
  fsrtMs: q.fsrtMs,
  overallMs: q.overallMs,
  spokenFwrtMs: q.spokenFwrtMs,
  spokenFsrtMs: q.spokenFsrtMs,
  spokenOverallMs: q.spokenOverallMs,
  appSpeakingMs: q.appSpeakingMs,
  echoMs: q.echoMs,
  answerChars: q.answerChars,
  error: q.error ?? '',
  question: q.text,
}));

fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(runDir, 'learners.csv'), csv(learnerRows));
fs.writeFileSync(path.join(runDir, 'questions.csv'), csv(questionRows));

const modeSection = (m, s) => `
<h2>${esc(modeTitle[m] ?? m)}</h2>
<div class="kpi"><b>${s.ok}/${s.learners}</b>learners completed</div>
<div class="kpi"><b>${s.questions.answered}/${s.questions.asked}</b>questions answered</div>
<div class="kpi"><b>${s.questions.timeouts}</b>timeouts</div>
<div class="kpi"><b>${s.questions.errors}</b>errors</div>
<div class="kpi"><b>${s.questions.errorRatePct ?? '-'}%</b>error rate</div>
<div class="kpi"><b>${s.questions.fsrt.median ?? '-'} / ${s.questions.fsrt.p95 ?? '-'}</b>FSRT median / P95 (ms)</div>
${m === 'instructor' ? `<div class="kpi"><b>${s.maxWatching}</b>max "students watching"</div><div class="kpi"><b>${s.avatarMissing}</b>avatar never shown</div>` : `<div class="kpi"><b>${s.anamBlockedLearners}</b>learners with avatar blocked</div>`}
<div class="kpi"><b>${s.apiFailures}</b>API failures</div>
${Object.keys(s.failuresByStep).length ? `<p class="note">Failures: ${esc(Object.entries(s.failuresByStep).map(([k, v]) => `${v}× ${k}`).join(' · '))}</p>` : ''}
${statTable('Response times', s.questions, METRIC_LABELS)}
${Object.entries(s.byLength).map(([len, qs]) => statTable(`Response times – ${len} questions (asked ${qs.asked}, answered ${qs.answered})`, { overall: qs.overall, fwrt: qs.fwrt, fsrt: qs.fsrt }, METRIC_LABELS)).join('')}
${Object.keys(s.byCourse).length > 1 ? Object.entries(s.byCourse).map(([c, qs]) => statTable(`Response times – course ${c} (asked ${qs.asked}, answered ${qs.answered})`, { overall: qs.overall, fwrt: qs.fwrt, fsrt: qs.fsrt }, METRIC_LABELS)).join('') : ''}
${statTable('Join / page timings', s.join)}
${s.media ? statTable('Media quality (per learner; fps, count, seconds, %, ms)', s.media) : ''}`;

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>AIMA perf – ${esc(summary.region)} ${esc(summary.scenario)} – ${esc(summary.runId)}</title><style>${CSS}</style></head><body>
<h1>AIMA AI response-time test – ${esc(summary.region)} – scenario ${esc(summary.scenario)}</h1>
<p>Run <code>${esc(summary.runId)}</code> · started ${esc(summary.startedAt)} · ${summary.learners} learners (${summary.ok} completed, ${summary.failed} failed)</p>
${notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}
<p>FWRT/FSRT/Overall are measured from the moment the learner submits the question. "(text)" = when the AI's streamed answer text reaches the browser; "heard" = when the same words appear in the avatar's spoken captions (Instructor) or the avatar audio starts (Mentor).</p>
${Object.entries(byMode).map(([m, s]) => modeSection(m, s)).join('')}
<h2>Learners</h2><div class="scroll"><table><tr>${Object.keys(learnerRows[0]).map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
${learnerRows.map((r) => `<tr class="${r.status === 'failed' ? 'failed' : ''}">${Object.keys(learnerRows[0]).map((c) => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</table></div>
<p>Raw data: <code>learners.csv</code>, <code>questions.csv</code>, <code>summary.json</code>, <code>learner-*.json</code></p>
</body></html>`;
fs.writeFileSync(path.join(runDir, 'report.html'), html);

for (const [m, s] of Object.entries(byMode)) {
  console.log(
    `${summary.region} ${summary.scenario} ${m}: learners ${s.ok}/${s.learners} ok, questions ${s.questions.answered}/${s.questions.asked} answered, ` +
      `timeouts ${s.questions.timeouts}, errors ${s.questions.errors}, FWRT p50 ${s.questions.fwrt.median}ms, FSRT p50 ${s.questions.fsrt.median}ms p95 ${s.questions.fsrt.p95}ms, Overall p50 ${s.questions.overall.median}ms`,
  );
}
notes.forEach((n) => console.log(`NOTE: ${n}`));
console.log(`Report: ${path.join(runDir, 'report.html')}`);
