import type { Page } from '@playwright/test';
import { cfg, environment, questions, type Credential, type Question } from './config';
import type { Recorder } from './recorder';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function apiName(url: string): string {
  const p = new URL(url).pathname;
  if (p === '/auth/login') return 'login';
  if (/^\/classrooms\/[^/]+\/join$/.test(p)) return 'join';
  if (/^\/classrooms\/[^/]+\/token$/.test(p)) return 'token';
  if (/^\/classrooms\/[^/]+$/.test(p)) return 'classroom';
  if (p === '/ai-tutor/mentor-chat/stream') return 'mentor-chat';
  if (p === '/ai-tutor/anam-session-token') return 'anam-token';
  if (p === '/metrics/mentor-session/heartbeat') return 'mentor-heartbeat';
  return p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
}

export interface Marks {
  avatarAt: number | null;
  wsOpenAt: number | null;
  consoleMarks: { t: number; text: string }[];
}

export function attachListeners(page: Page, rec: Recorder): Marks {
  const d = rec.data;
  const marks: Marks = { avatarAt: null, wsOpenAt: null, consoleMarks: [] };
  page.on('console', (msg) => {
    const text = msg.text();
    if (text.includes('[avatar] video track attached') || text.includes('[avatar] video attached on element mount')) {
      if (marks.avatarAt === null) marks.avatarAt = Date.now();
    }
    if (text.includes('[mentor-latency]')) marks.consoleMarks.push({ t: Date.now(), text: text.replace(/%c/g, '').slice(0, 200) });
    if (text.includes('api.anam.ai') && /CORS|blocked/i.test(text)) d.anamBlocked++;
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
    if (!req.url().startsWith(environment.apiUrl)) return;
    const timing = req.timing();
    const resp = await req.response().catch(() => null);
    if (d.api.length > 3000) return;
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
    const u = req.url();
    const isApi = u.startsWith(environment.apiUrl);
    if (!isApi && !/livekit|anam\.ai/.test(u)) return;
    d.api.push({
      name: isApi ? apiName(u) : u.includes('anam.ai') ? 'anam' : 'livekit',
      method: req.method(),
      url: u.split('?')[0],
      status: null,
      ms: null,
      t: Date.now(),
      failed: req.failure()?.errorText ?? 'failed',
    });
  });
  return marks;
}

export async function login(page: Page, cred: Credential, rec: Recorder) {
  rec.step = 'login';
  const t0 = Date.now();
  await page.goto(`${environment.baseUrl}/login`, { waitUntil: 'load' });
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
  const loginResp = page.waitForResponse((r) => r.url().startsWith(`${environment.apiUrl}/auth/login`), { timeout: 60_000 });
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

export async function readHeader(page: Page): Promise<{ slide: number | null; watching: number | null }> {
  return page
    .evaluate(() => {
      const txt = document.body?.innerText ?? '';
      const s = txt.match(/Slide (\d+) of \d+/);
      const w = txt.match(/(\d+) students? watching/);
      return { slide: s ? Number(s[1]) : null, watching: w ? Number(w[1]) : null };
    })
    .catch(() => ({ slide: null, watching: null }));
}

export interface Drained {
  events: { t: number; m: any }[];
  captions: { t: number; text: string }[];
  counts: Record<string, number>;
}

export async function drain(page: Page): Promise<Drained> {
  return page
    .evaluate(() => (window as any).__aimaDrain?.() ?? { events: [], captions: [], counts: {} })
    .catch(() => ({ events: [], captions: [], counts: {} }));
}

export async function sampleStats(page: Page, rec: Recorder) {
  const stats = await page.evaluate(() => (window as any).__aimaStats?.()).catch(() => null);
  const h = await readHeader(page);
  rec.data.samples.push({ t: Date.now(), slide: h.slide, watching: h.watching, stats });
}

export function nextQuestionDelayMs(): number {
  const { min, max } = cfg.questionIntervalSeconds;
  return Math.round((min + Math.random() * Math.max(0, max - min)) * 1000);
}

export function pickQuestion(): Question {
  return questions[Math.floor(Math.random() * questions.length)];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function phraseFromStart(text: string, words: number): string {
  return norm(text).split(' ').slice(0, words).join(' ');
}

export function phraseFromEnd(text: string, words: number): string {
  const w = norm(text).split(' ');
  return w.slice(Math.max(0, w.length - words)).join(' ');
}

export function findSpoken(captions: { t: number; text: string }[], since: number, phrase: string): number | null {
  if (!phrase) return null;
  for (const c of captions) {
    if (c.t < since) continue;
    if (norm(c.text).includes(phrase)) return c.t;
  }
  return null;
}
