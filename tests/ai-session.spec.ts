import { test, type Page } from '@playwright/test';
import { cfg, students, type Credential } from '../src/config';
import { pageHook } from '../src/page-hook';
import { Recorder, type QuestionResult } from '../src/recorder';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function apiName(url: string): string {
  const p = new URL(url).pathname;
  if (p === '/auth/login') return 'login';
  if (/^\/classrooms\/[^/]+\/join$/.test(p)) return 'join';
  if (/^\/classrooms\/[^/]+\/token$/.test(p)) return 'token';
  if (/^\/classrooms\/[^/]+$/.test(p)) return 'classroom';
  return p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
}

function attachListeners(page: Page, rec: Recorder, marks: { avatarAt: number | null; wsOpenAt: number | null }) {
  const d = rec.data;
  page.on('console', (msg) => {
    const text = msg.text();
    if (text.includes('[avatar] video track attached') && marks.avatarAt === null) marks.avatarAt = Date.now();
    if (msg.type() === 'error' && d.consoleErrors.length < 200) d.consoleErrors.push({ t: Date.now(), text: text.slice(0, 300) });
  });
  page.on('pageerror', (err) => {
    if (d.pageErrors.length < 200) d.pageErrors.push({ t: Date.now(), text: err.message.slice(0, 300) });
  });
  page.on('websocket', (ws) => {
    if (!ws.url().includes('livekit')) return;
    if (marks.wsOpenAt === null) marks.wsOpenAt = Date.now();
    d.wsEvents.push({ t: Date.now(), type: 'open' });
    ws.on('close', () => d.wsEvents.push({ t: Date.now(), type: 'close' }));
    ws.on('socketerror', (e) => d.wsEvents.push({ t: Date.now(), type: 'error', detail: String(e).slice(0, 200) }));
  });
  page.on('requestfinished', async (req) => {
    if (!req.url().startsWith(cfg.apiUrl)) return;
    const timing = req.timing();
    const resp = await req.response().catch(() => null);
    d.api.push({
      name: apiName(req.url()),
      method: req.method(),
      url: req.url().split('?')[0],
      status: resp?.status() ?? null,
      ms: timing.responseEnd >= 0 ? Math.round(timing.responseEnd) : null,
      t: Date.now(),
    });
  });
  page.on('requestfailed', (req) => {
    if (!req.url().startsWith(cfg.apiUrl) && !req.url().includes('livekit')) return;
    d.api.push({
      name: req.url().includes('livekit') ? 'livekit' : apiName(req.url()),
      method: req.method(),
      url: req.url().split('?')[0],
      status: null,
      ms: null,
      t: Date.now(),
      failed: req.failure()?.errorText ?? 'failed',
    });
  });
}

async function login(page: Page, cred: Credential, rec: Recorder) {
  rec.step = 'login';
  const t0 = Date.now();
  await page.goto(`${cfg.baseUrl}/login`, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  const email = page.locator('input[type="email"]');
  const password = page.locator('input[type="password"]');
  for (let attempt = 0; attempt < 5; attempt++) {
    await email.fill(cred.email);
    await password.fill(cred.password);
    await sleep(300);
    if ((await email.inputValue()) === cred.email && (await password.inputValue()) === cred.password) break;
    await sleep(1000);
  }
  const loginResp = page.waitForResponse((r) => r.url().startsWith(`${cfg.apiUrl}/auth/login`), { timeout: 60_000 });
  await page.getByRole('button', { name: /^log in/i }).click();
  const resp = await loginResp;
  if (resp.status() >= 400) throw new Error(`login failed: HTTP ${resp.status()}`);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
  rec.data.timings.loginMs = Date.now() - t0;
  rec.data.userId = await page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('user') ?? '{}').id ?? null;
    } catch {
      return null;
    }
  });
}

async function readHeader(page: Page): Promise<{ slide: number | null; watching: number | null }> {
  return page
    .evaluate(() => {
      const txt = document.body?.innerText ?? '';
      const s = txt.match(/Slide (\d+) of \d+/);
      const w = txt.match(/(\d+) students? watching/);
      return { slide: s ? Number(s[1]) : null, watching: w ? Number(w[1]) : null };
    })
    .catch(() => ({ slide: null, watching: null }));
}

function processMessages(msgs: { t: number; m: any }[], rec: Recorder) {
  const d = rec.data;
  for (const { t, m } of msgs) {
    if (m.type === 'lecture-pause') d.lecturePauses++;
    if (m.type === 'no-lecture') d.noLecture++;
    if (m.type !== 'transcript-entry') continue;
    const role = m.entry?.role;
    if (role === 'user' && m.fromUserId && m.fromUserId === d.userId) {
      const q = d.questions.find((x) => !x.entryId && x.text === m.entry?.text);
      if (q) {
        q.entryId = m.entryId;
        q.echoMs = t - q.sentAt;
      }
    } else if (role === 'assistant' && m.inReplyTo) {
      const q = d.questions.find((x) => x.entryId === m.inReplyTo);
      if (!q) continue;
      if (q.firstTokenMs === null) q.firstTokenMs = t - q.sentAt;
      if (m.entry?.streaming === false && q.finalMs === null) {
        q.finalMs = t - q.sentAt;
        q.grounding = m.entry?.grounding?.label ?? null;
        q.answerPreview = String(m.entry?.text ?? '').slice(0, 160);
      }
    }
  }
}

async function poll(page: Page, rec: Recorder, withStats: boolean) {
  const drained = await page
    .evaluate(() => (window as any).__aimaDrain?.() ?? { msgs: [], counts: {} })
    .catch(() => ({ msgs: [], counts: {} }));
  rec.data.msgCounts = drained.counts;
  processMessages(drained.msgs, rec);
  if (!withStats) return;
  const stats = await page.evaluate(() => (window as any).__aimaStats?.()).catch(() => null);
  const h = await readHeader(page);
  rec.data.samples.push({ t: Date.now(), slide: h.slide, watching: h.watching, stats });
}

async function askQuestion(page: Page, rec: Recorder, text: string) {
  const box = page.getByRole('textbox', { name: 'Ask a question' });
  await box.waitFor({ state: 'visible', timeout: 15_000 });
  await box.fill(text);
  const h = await readHeader(page);
  const q: QuestionResult = {
    text,
    sentAt: Date.now(),
    slideAtSend: h.slide,
    entryId: null,
    echoMs: null,
    firstTokenMs: null,
    finalMs: null,
    grounding: null,
    answerPreview: null,
  };
  rec.data.questions.push(q);
  await box.press('Enter');
}

function questionSchedule(index: number, roomStart: number): { at: number; text: string }[] {
  const n = cfg.questionsPerStudent;
  if (n <= 0 || cfg.questions.length === 0) return [];
  const windowStart = roomStart + cfg.questionStartAfterSeconds * 1000;
  const windowEnd = roomStart + cfg.sessionMinutes * 60_000 - 15_000;
  const span = Math.max(1000, windowEnd - windowStart);
  const slot = span / n;
  return Array.from({ length: n }, (_, k) => ({
    at: Math.round(windowStart + k * slot + Math.random() * slot * 0.8),
    text: cfg.questions[(index + k) % cfg.questions.length],
  }));
}

for (const [index, cred] of students.entries()) {
  const label = `student ${String(index + 1).padStart(2, '0')} ${cred.email}`;

  test(label, async ({ browser }) => {
    const rec = new Recorder(index, cred.email);
    const marks = { avatarAt: null as number | null, wsOpenAt: null as number | null };
    const delay = students.length > 1 ? Math.round((index * cfg.rampUpSeconds * 1000) / students.length) : 0;
    await sleep(delay);

    const context = await browser.newContext();
    await context.addInitScript(pageHook);
    const page = await context.newPage();
    attachListeners(page, rec, marks);

    try {
      await login(page, cred, rec);

      rec.step = 'open-course';
      const tc = Date.now();
      await page.goto(`${cfg.baseUrl}/my-courses/${cfg.courseId}`, { waitUntil: 'domcontentloaded' });
      const startButtons = page.getByRole('button', { name: /^(start|join|resume|rejoin) session$/i });
      await startButtons.nth(cfg.moduleIndex).waitFor({ state: 'visible', timeout: 60_000 });
      rec.data.timings.courseLoadMs = Date.now() - tc;

      rec.step = 'start-session';
      const tClick = Date.now();
      await startButtons.nth(cfg.moduleIndex).click();
      await page.waitForURL(/\/my-classrooms\/[^/]+\/room/, { timeout: 60_000 });
      rec.data.timings.clickToRoomUrlMs = Date.now() - tClick;

      const avatarDeadline = tClick + cfg.avatarTimeoutSeconds * 1000;
      const checkAvatar = async () => {
        if (marks.avatarAt !== null || Date.now() > avatarDeadline) return;
        const playing = await page
          .evaluate(() =>
            Array.from(document.querySelectorAll('video')).some(
              (v) => v.readyState >= 2 && v.videoWidth > 0 && !v.paused,
            ),
          )
          .catch(() => false);
        if (playing && marks.avatarAt === null) marks.avatarAt = Date.now();
        if (marks.avatarAt !== null) rec.data.timings.clickToAvatarMs = marks.avatarAt - tClick;
      };

      rec.step = 'wait-lecture';
      const lectureDeadline = tClick + cfg.lectureStartTimeoutSeconds * 1000;
      while (rec.data.timings.clickToFirstSlideMs === null) {
        if (Date.now() > lectureDeadline) {
          throw new Error(`lecture did not start within ${cfg.lectureStartTimeoutSeconds}s (stuck on "Waiting for the lecture to begin")`);
        }
        await poll(page, rec, false);
        await checkAvatar();
        if ((await readHeader(page)).slide !== null) rec.data.timings.clickToFirstSlideMs = Date.now() - tClick;
        else await sleep(250);
      }
      if (marks.wsOpenAt !== null) rec.data.timings.clickToWsOpenMs = marks.wsOpenAt - tClick;

      rec.step = 'in-session';
      const roomStart = Date.now();
      const sessionEnd = roomStart + cfg.sessionMinutes * 60_000;
      const schedule = questionSchedule(index, roomStart);
      let nextStats = 0;

      while (Date.now() < sessionEnd) {
        if (page.isClosed()) throw new Error('page closed unexpectedly');
        const now = Date.now();
        if (schedule.length && now >= schedule[0].at) {
          const q = schedule.shift()!;
          rec.step = 'ask-question';
          await askQuestion(page, rec, q.text).catch((e) => {
            rec.data.consoleErrors.push({ t: Date.now(), text: `ask failed: ${String(e).slice(0, 200)}` });
          });
          rec.step = 'in-session';
        }
        await checkAvatar();
        const withStats = now >= nextStats;
        if (withStats) nextStats = now + cfg.statsIntervalSeconds * 1000;
        await poll(page, rec, withStats);
        await sleep(1000);
      }

      rec.step = 'wait-answers';
      const answerDeadline = Math.max(
        Date.now(),
        ...rec.data.questions.map((q) => q.sentAt + cfg.answerTimeoutSeconds * 1000),
      );
      while (Date.now() < answerDeadline && rec.data.questions.some((q) => q.finalMs === null)) {
        await poll(page, rec, false);
        await sleep(1000);
      }
      await poll(page, rec, true);
      rec.data.timings.inRoomSeconds = Math.round((Date.now() - roomStart) / 1000);

      rec.step = 'leave';
      if (cfg.leaveMode === 'leave') {
        await page.getByRole('button', { name: 'Leave' }).click();
        await sleep(2000);
      }
    } catch (err) {
      rec.fail(err);
      await page.screenshot({ path: test.info().outputPath('failure.png') }).catch(() => {});
      throw err;
    } finally {
      const file = rec.save();
      test.info().annotations.push({ type: 'result', description: file });
      await context.close().catch(() => {});
    }
  });
}
