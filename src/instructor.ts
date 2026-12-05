import type { Page } from '@playwright/test';
import { cfg, environment, type Assignment } from './config';
import { newQuestion, type Recorder } from './recorder';
import {
  drain,
  findSpoken,
  nextQuestionDelayMs,
  phraseFromEnd,
  phraseFromStart,
  pickQuestion,
  readHeader,
  sampleStats,
  sleep,
  type Marks,
} from './common';

export async function runInstructor(page: Page, rec: Recorder, a: Assignment, marks: Marks) {
  const d = rec.data;
  const captions: { t: number; text: string }[] = [];

  const process = (events: { t: number; m: any }[]) => {
    for (const { t, m } of events) {
      if (m.type === 'lecture-pause') d.lecturePauses++;
      if (m.type === 'no-lecture') d.noLecture++;
      if (m.type === 'transcript-entry' && m.entry?.role === 'user' && m.fromUserId && m.fromUserId === d.userId) {
        const q = d.questions.find((x) => !x.entryId && x.text === m.entry?.text);
        if (q) {
          q.entryId = m.entryId;
          q.echoMs = t - q.sentAt;
        }
      }
      if (m.type === 'answer-progress') {
        const q = d.questions.find((x) => x.entryId && x.entryId === m.inReplyTo);
        if (!q) continue;
        if (m.kind === 'first' && q.fwrtMs === null) q.fwrtMs = t - q.sentAt;
        if (m.kind === 'sentence' && q.fsrtMs === null) {
          q.fsrtMs = t - q.sentAt;
          q.firstSentence = String(m.text ?? '').slice(0, 300);
        }
        if (m.kind === 'final' && q.overallMs === null) {
          q.overallMs = t - q.sentAt;
          q.answerChars = String(m.text ?? '').length;
          q.grounding = m.grounding ?? null;
          q.status = 'answered';
          (q as any).__answer = String(m.text ?? '');
        }
      }
    }
  };

  const poll = async () => {
    const r = await drain(page);
    d.msgCounts = r.counts;
    captions.push(...r.captions);
    process(r.events);
  };

  const checkAvatar = async (tClick: number) => {
    if (marks.avatarAt !== null && d.timings.clickToAvatarMs === null) d.timings.clickToAvatarMs = marks.avatarAt - tClick;
    if (marks.avatarAt !== null || Date.now() > tClick + cfg.avatarTimeoutSeconds * 1000) return;
    const playing = await page
      .evaluate(() =>
        Array.from(document.querySelectorAll('video')).some((v) => v.readyState >= 2 && v.videoWidth > 0 && !v.paused),
      )
      .catch(() => false);
    if (playing) {
      marks.avatarAt = Date.now();
      d.timings.clickToAvatarMs = marks.avatarAt - tClick;
    }
  };

  rec.step = 'open-course';
  const tc = Date.now();
  await page.goto(`${environment.baseUrl}/my-courses/${a.course!.courseId}`, { waitUntil: 'domcontentloaded' });
  const startButtons = page.getByRole('button', { name: /^(start|join|resume|rejoin) session$/i });
  await startButtons.nth(a.course!.moduleIndex).waitFor({ state: 'visible', timeout: 60_000 });
  d.timings.pageLoadMs = Date.now() - tc;

  rec.step = 'start-session';
  const tClick = Date.now();
  await startButtons.nth(a.course!.moduleIndex).click();
  await page.waitForURL(/\/my-classrooms\/[^/]+\/room/, { timeout: 60_000 });
  d.timings.clickToRoomUrlMs = Date.now() - tClick;

  rec.step = 'wait-lecture';
  const lectureDeadline = tClick + cfg.lectureStartTimeoutSeconds * 1000;
  while (d.timings.clickToFirstSlideMs === null) {
    if (Date.now() > lectureDeadline) {
      throw new Error(`lecture did not start within ${cfg.lectureStartTimeoutSeconds}s (stuck on "Waiting for the lecture to begin")`);
    }
    await poll();
    await checkAvatar(tClick);
    if ((await readHeader(page)).slide !== null) d.timings.clickToFirstSlideMs = Date.now() - tClick;
    else await sleep(250);
  }
  if (marks.wsOpenAt !== null) d.timings.clickToWsOpenMs = marks.wsOpenAt - tClick;

  rec.step = 'in-session';
  const start = Date.now();
  const end = start + cfg.sessionMinutes * 60_000;
  let nextAsk = start + cfg.firstQuestionAfterSeconds * 1000;
  let nextStats = 0;

  while (Date.now() < end) {
    if (page.isClosed()) throw new Error('page closed unexpectedly');
    const now = Date.now();
    if (now >= nextAsk && now < end - 10_000) {
      const q = pickQuestion();
      rec.step = 'ask-question';
      try {
        const box = page.getByRole('textbox', { name: 'Ask a question' });
        await box.waitFor({ state: 'visible', timeout: 15_000 });
        await box.fill(q.text);
        const h = await readHeader(page);
        const qr = newQuestion(q.id, q.length, q.text, h.slide);
        d.questions.push(qr);
        await box.press('Enter');
      } catch (e) {
        d.consoleErrors.push({ t: Date.now(), text: `ask failed: ${String(e).slice(0, 200)}` });
      }
      rec.step = 'in-session';
      nextAsk = Date.now() + nextQuestionDelayMs();
    }
    await checkAvatar(tClick);
    if (now >= nextStats) {
      nextStats = now + cfg.statsIntervalSeconds * 1000;
      await sampleStats(page, rec);
    }
    await poll();
    for (const q of d.questions) {
      if (q.status === 'pending' && now - q.sentAt > cfg.answerTimeoutSeconds * 1000) q.status = 'timeout';
    }
    await sleep(500);
  }

  rec.step = 'wait-answers';
  const answerDeadline = Math.max(Date.now(), ...d.questions.map((q) => q.sentAt + cfg.answerTimeoutSeconds * 1000));
  while (Date.now() < answerDeadline && d.questions.some((q) => q.status === 'pending')) {
    await poll();
    await sleep(500);
  }
  await poll();
  await sampleStats(page, rec);
  d.timings.activeSeconds = Math.round((Date.now() - start) / 1000);

  for (const q of d.questions) {
    const answer: string = (q as any).__answer ?? '';
    delete (q as any).__answer;
    if (!answer) continue;
    q.spokenFwrtMs = rel(findSpoken(captions, q.sentAt, phraseFromStart(answer, 5)), q.sentAt);
    if (q.firstSentence) q.spokenFsrtMs = rel(findSpoken(captions, q.sentAt, phraseFromEnd(q.firstSentence, 4)), q.sentAt);
    q.spokenOverallMs = rel(findSpoken(captions, q.sentAt, phraseFromEnd(answer, 4)), q.sentAt);
  }
  if (d.questions.length && d.questions.every((q) => q.spokenFwrtMs === null)) {
    rec.note('Instructor answered typed questions in the Q&A text panel only; the avatar did not speak them (no caption match).');
  }

  rec.step = 'leave';
  if (cfg.leaveMode === 'leave') {
    await page.getByRole('button', { name: 'Leave' }).click();
    await sleep(2000);
  }
}

function rel(t: number | null, since: number): number | null {
  return t === null ? null : t - since;
}
