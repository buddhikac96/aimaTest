import type { Page } from '@playwright/test';
import { cfg, environment } from './config';
import { newQuestion, type QuestionResult, type Recorder } from './recorder';
import { drain, nextQuestionDelayMs, pickQuestion, sampleStats, sleep, type Marks } from './common';

const SPEECH_ENERGY_DELTA = 0.0001;

export async function runMentor(page: Page, rec: Recorder, marks: Marks) {
  const d = rec.data;
  let consumedMarks = 0;
  let lastEnergy: number | null = null;

  const current = (): QuestionResult | undefined => [...d.questions].reverse().find((q) => q.status === 'pending');

  const process = (events: { t: number; m: any }[]) => {
    for (const { t, m } of events) {
      if (m.type !== 'mentor-stream') continue;
      const q = [...d.questions].reverse().find((x) => x.text === m.query && x.overallMs === null && x.status !== 'error');
      if (!q) continue;
      if (m.kind === 'start') {
        q.echoMs = t - q.sentAt;
        if (m.status >= 400) {
          q.status = 'error';
          q.error = `mentor-chat HTTP ${m.status}`;
        }
      } else if (m.kind === 'first' && q.fwrtMs === null) q.fwrtMs = t - q.sentAt;
      else if (m.kind === 'sentence' && q.fsrtMs === null) {
        q.fsrtMs = t - q.sentAt;
        q.firstSentence = String(m.text ?? '').slice(0, 300);
      } else if (m.kind === 'done') {
        q.overallMs = t - q.sentAt;
        q.answerChars = String(m.text ?? '').length;
        q.status = q.answerChars > 0 ? 'answered' : 'error';
        if (!q.answerChars) q.error = 'empty answer';
      } else if (m.kind === 'error') {
        q.status = 'error';
        q.error = String(m.error ?? 'stream error');
      }
    }
    for (; consumedMarks < marks.consoleMarks.length; consumedMarks++) {
      const mk = marks.consoleMarks[consumedMarks];
      const q = [...d.questions].reverse().find((x) => x.sentAt <= mk.t);
      if (!q) continue;
      const n = Number((mk.text.match(/at (\d+)ms/) || [])[1]);
      if (!Number.isFinite(n)) continue;
      if (/filler spoken/.test(mk.text) && q.appFillerMs === null) q.appFillerMs = n;
      if (/avatar speaking/.test(mk.text) && q.appSpeakingMs === null) q.appSpeakingMs = n;
    }
  };

  const checkAudio = async () => {
    const q = current();
    const energy = await page
      .evaluate(async () => (await (window as any).__aimaStats?.())?.audio?.totalAudioEnergy ?? null)
      .catch(() => null);
    if (energy === null) return;
    if (q && q.spokenFwrtMs === null && lastEnergy !== null && energy - lastEnergy > SPEECH_ENERGY_DELTA) {
      q.spokenFwrtMs = Date.now() - q.sentAt;
    }
    lastEnergy = energy;
  };

  rec.step = 'open-mentor';
  const t0 = Date.now();
  await page.goto(`${environment.baseUrl}/mentor`, { waitUntil: 'domcontentloaded' });
  const box = page.getByRole('textbox', { name: 'Ask your mentor a question' });
  await box.waitFor({ state: 'visible', timeout: 60_000 });
  d.timings.pageLoadMs = Date.now() - t0;
  await sleep(3000);
  d.timings.mentorReadyMs = Date.now() - t0;

  rec.step = 'in-session';
  const start = Date.now();
  const end = start + cfg.sessionMinutes * 60_000;
  let nextAsk = start + cfg.firstQuestionAfterSeconds * 1000;
  let nextStats = 0;

  while (Date.now() < end) {
    if (page.isClosed()) throw new Error('page closed unexpectedly');
    const now = Date.now();
    const pending = current();
    if (pending && now - pending.sentAt > cfg.answerTimeoutSeconds * 1000) pending.status = 'timeout';
    if (!current() && now >= nextAsk && now < end - 10_000) {
      const q = pickQuestion();
      rec.step = 'ask-question';
      try {
        await box.fill(q.text);
        const send = page.getByRole('button', { name: 'Send' });
        await send.waitFor({ state: 'visible', timeout: 10_000 });
        const qr = newQuestion(q.id, q.length, q.text, null);
        d.questions.push(qr);
        await send.click({ timeout: 10_000 });
      } catch (e) {
        d.consoleErrors.push({ t: Date.now(), text: `ask failed: ${String(e).slice(0, 200)}` });
      }
      rec.step = 'in-session';
      nextAsk = Date.now() + nextQuestionDelayMs();
    }
    if (now >= nextStats) {
      nextStats = now + cfg.statsIntervalSeconds * 1000;
      await sampleStats(page, rec);
    }
    process((await drain(page)).events);
    if (current()) await checkAudio();
    await sleep(500);
  }

  rec.step = 'wait-answers';
  const q = current();
  if (q) {
    const deadline = q.sentAt + cfg.answerTimeoutSeconds * 1000;
    while (Date.now() < deadline && q.status === 'pending') {
      process((await drain(page)).events);
      await checkAudio();
      await sleep(500);
    }
  }
  process((await drain(page)).events);
  await sampleStats(page, rec);
  d.timings.activeSeconds = Math.round((Date.now() - start) / 1000);

  if (d.anamBlocked > 0) {
    rec.note('Mentor avatar (api.anam.ai) was blocked from this network, so spoken FWRT/FSRT could not be measured; text-stream times and app [mentor-latency] marks are still recorded.');
  }

  rec.step = 'leave';
  if (cfg.leaveMode === 'leave') {
    await page.getByRole('button', { name: 'Leave' }).click().catch(() => {});
    await sleep(2000);
  }
}
